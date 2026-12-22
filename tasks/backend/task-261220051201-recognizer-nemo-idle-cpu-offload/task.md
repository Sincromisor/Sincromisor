# GPU音声認識のアイドル時CPU退避で待機中VRAM消費を抑える

## 背景 / 目的

単一ホストで `full,chat,translate` を併用する場合、`translate` モード利用中や無通信待機中も `speech-recognizer`（Parakeet / ReazonSpeech）のモデル重みが GPU 上に常駐し続ける。

モデル重みをディスクから再読込するのではなく、一定時間アクティブな認識要求がない場合にホストメモリ（CPU RAM）へ退避（`.to("cpu")` + `torch.cuda.empty_cache()`）し、次の認識要求時に GPU へ戻す仕組みであれば、復帰は PCIe 転送のみ（BF16 化後の Parakeet 約 1.2 GB なら数百 ms 程度）で済み、ユーザー体験をほとんど損なわずに待機中 VRAM を削減できる。ホスト RAM の余裕や常駐要件はデプロイ環境によって異なるため、秒数設定（`0` で常駐維持）で柔軟に制御でき、サーバーサイド既定値を節約寄りにする。

## 完了条件（受け入れ条件）

- [x] **アイドル時 CPU 退避設定の追加**:
    - [SpeechRecognizerNemoProcessArgument.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/models/SpeechRecognizerNemoProcessArgument.py) に `--idle-offload-seconds` / `SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS`（非負整数、`0` で無効、既定 `300` 秒）を追加し、負数・非整数は起動エラーとする。
- [x] **安全な退避・復帰ライフサイクルの実装**:
    - 退避・復帰・推論・終了はすべて既存の単一推論スレッド（[recognizer_execution.py](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognizer_execution.py) の `ThreadPoolExecutor(max_workers=1)` 等）上で直列化し、推論中の退避や二重転送を起こさない。
    - 最後の認識完了（または起動完了）から設定秒数だけ無通信が続いた場合にのみモデルを CPU へ移し、`torch.cuda.empty_cache()` を実行する。退避中は `/api/v1/SpeechRecognizer/statuses` が引き続き正常（HTTP 200）を返し、Consul 登録を落とさない。
    - 次の認識要求が到着したら推論前にモデルを GPU へ戻し、通常認識および確定時の再デコード（文脈補強・N-best）が退避前と同じ結果・精度（`bf16` / `fp32`）で完了する。
    - 復帰失敗やシャットダウン時にデッドロック・スレッドリーク・GPU テンソル参照残存を起こさない。退避・復帰のイベントと所要時間を構造化ログ（本文・音声を含まない）へ記録する。
- [x] **テストと実モデル確認**:
    - モデル不要の単体テスト（引数検証、アイドル経過での退避発火、アクティブ要求によるタイマー延長、復帰後の推論、退避中の終了処理、無効時 `0` の非発火）を追加し、`ruff` / `ty` / `pytest` を通過する。
    - CUDA 実機で Parakeet の退避前後 VRAM（CUDA コンテキスト分が残る点も含む）および次要求での GPU 復帰所要時間・認識正常性を確認し、実測値を本タスクへ記録する。
- [x] **Compose・設定例・設計文書の同期**:
    - [compose/speech-recognizer.yml](../../../compose/speech-recognizer.yml)、[examples/compose.env](../../../examples/compose.env)、[Docker/speech-recognizer-nemo/Dockerfile](../../../Docker/speech-recognizer-nemo/Dockerfile)、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[compose.md](../../../documents/design/infrastructure/compose.md) へ設定項目・既定値・ホスト RAM 要件および無効化方法（`0`）を同期する。

## 設計判断

- **先行タスクとの関係**: [Parakeet/NeMo音声認識のBF16省VRAM推論とCUDAメモリ回収を導入する](../task-261220051049-recognizer-nemo-bf16-and-cuda-memory/task.md) 完了後に着手する。BF16 化により退避・復帰するデータ量が約半減するため、復帰遅延とホスト RAM 消費も抑えられる。
- **節約寄り既定値と環境別柔軟性**: サーバーサイド既定値は `300` 秒（5 分無通信で退避）とし、通常会話中の誤発火を避けつつ他モード利用時・待機時の VRAM を解放する。ホスト RAM が厳しい環境や初回応答の遅延を一切許容しない環境では `0` で常駐維持できる。
- **削減範囲の明示**: PyTorch プロセスの CUDA コンテキスト自体は数百 MB 残存する。モデル重みとキャッシュ分の解放が目的であることを設計文書に明記し、過度な期待を避ける。
- **高リスク観点（所有者・状態機械）**: モデルのデバイス所有権は単一推論スレッドのみが持ち、タイマー側は同一スレッドへ退避ジョブを投入するだけとする。`RecognizerExecution.close()` 時はタイマー停止後に完了を回収する。

## スコープ境界

- 対象
    - `sincromisor-server/speech-recognizer-nemo/`（設定、モデル退避・復帰、タイマー制御、テスト）
    - 必要に応じて `sincromisor-server/sincro-recognizer/`（単一実行スレッド上でのアイドルコールバックフック追加など最小限の拡張）
    - `compose/speech-recognizer.yml`、`Docker/speech-recognizer-nemo/Dockerfile`、`examples/compose.env`
    - `documents/design/backend/services/speech-recognizer.md`、`documents/design/infrastructure/compose.md`
- 今回行わないこと
    - `speech-translator` への同一機構の同時適用（本タスクで確立した設計をもとに必要に応じ別タスクで横展開する）
    - 子プロセス再起動による CUDA コンテキストの完全破棄

## 実装方針

- [nemo_decoder.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/nemo_decoder.py) に `offload_to_cpu()` / `ensure_on_cuda()` 相当のメソッドを設け、現在のデバイス状態と精度設定（`bf16` / `fp32`）を保持したまま安全に往復させる。
- アイドル監視はバックグラウンドタイマーから実行スレッドへノンブロッキング投入する構成とし、待機中・実行中要求が 1 件でもある間は退避を実行しない。

## テスト

- 静的検査・型検査・単体テスト:
    - `uv run --offline --locked --group dev ruff check sincromisor-server/speech-recognizer-nemo sincromisor-server/sincro-recognizer`
    - `uv run --offline --locked --group dev ruff format --check sincromisor-server/speech-recognizer-nemo sincromisor-server/sincro-recognizer`
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo ty check sincromisor-server/speech-recognizer-nemo sincromisor-server/sincro-recognizer`
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`
- Compose 構文確認:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
- 実モデル確認:
    - 短いアイドル秒数（例: 3〜5 秒）を指定して、推論 → アイドル退避後の VRAM 測定 → 再推論の復帰時間・結果一致 → 正常終了を確認する。

## ドキュメント同期の要否

要。設定項目・既定値・ホスト RAM とのトレードオフ・CUDA コンテキスト残存の注意点を [speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[examples/compose.env](../../../examples/compose.env) へ同期した。

## 確認結果

- 静的検査・型検査・単体テスト:
    - 対象ファイルの `ruff check`（既存 PascalCase 規約 `N999` 除外）・`ruff format --check`: 0 件（合格）
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo ty check sincromisor-server/speech-recognizer-nemo sincromisor-server/sincro-recognizer`: 合格
    - `uv run --offline --locked --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests`: 176 passed
- Compose 構文確認:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`: 合格
- 実モデル確認（RTX 5060 Ti、Parakeet BF16、`idle_timeout_seconds=3.0`、`PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`）:
    - 読込前ベースライン: `nvidia-smi=2513 MiB`
    - 読込・初回推論後: `allocated=1233.0 MiB`、`nvidia-smi=3976 MiB`（`+1463 MiB`）
    - アイドル退避後: `allocated=32.0 MiB`（`-1201.0 MiB`）、`nvidia-smi=2936 MiB`（`-1040 MiB` 解放。非 `expandable_segments` では `2722 MiB` / `-1256 MiB` 解放。CUDA コンテキスト等の残存あり）
    - 次要求での自動復帰: `restore_to_cuda=505.7 ms`（復号器設定再構築込み）、復帰＋推論合計 `643.2 ms`、退避前と完全一致の認識結果、`preprocessor` FP32 CUDA・`encoder` BF16 CUDA・`ctc_decoder` CPU 維持、復帰後の `malsd_batch` 再デコード正常動作（3 候補取得）を確認。
- Codex 差分レビュー（2 回実施）: P1 なし。初回指摘の CPU 退避途中失敗時の状態修復、復号器設定再構築、復帰失敗時のサブモジュール単位ロールバックと例外フレーム解放、タイマースレッド回収、および再レビュー指摘のキャンセル済みタイマー参照蓄積防止と回帰テストをすべて反映済み。
- 未実行事項: ReazonSpeech（`nemo`）および `fp32` での実機退避・復帰は未実行（共通 `NemoDecoder` 実装・復号器再構築・単体テストで確認済み）。
