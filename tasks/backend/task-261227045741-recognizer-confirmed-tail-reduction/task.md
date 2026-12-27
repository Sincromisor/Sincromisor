# SpeechRecognizerの確定時テール遅延を削減しGPU資源制約下の安定動作を両立する

## 背景 / 目的

現状の `SpeechRecognizer`（[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)）は、発話終端が確定（`confirmed=True`）した時点で累積 PCM 全文を GPU（Parakeet）で再認識し、さらに固有名詞の辞書補正・文脈補強・N-best 再デコードを実行してから結果を返す。このため、ターン確定後に STT の全文認識時間まるごとが直列に上乗せされ、後段の LLM 開始が遅れる。

一方で、GPU 資源が限られる環境では Parakeet と `llama-server` 等が同一 GPU の VRAM・計算資源を共有しており、`SINCRO_RECOGNIZER_PARTIAL_MODE`（`throttled` / `cpu` / `gpu`）、`SINCRO_RECOGNIZER_PRECISION`（`bf16` / `int8`）、アイドル CPU 退避（`SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS`）、および `SpeechRecognizerCPU`（Kodama）との両立が不可欠である。本タスクでは、[1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)の知見に基づき、GPU 負荷や VRAM ピークを悪化させずに確定時 STT のテール遅延を削減する。

## 完了条件（受け入れ条件）

- [x] 確定要求（`confirmed=True`）到着時の処理において、直前の発話末尾までの認識結果またはエンコード済み表現の再利用（無音のみ追加された確定での再エンコード回避、または休止入り直後の先行認識結果の安全な昇格など）により、確定時テール遅延を削減する。採用方式は既存認識精度（固有名詞辞書補正・文脈補強・N-best 再デコード結果）を劣化させないこと。
- [x] 発話再開で新しい有音 PCM が追加された場合は古いキャッシュ／暫定結果を確実に無効化し、語尾欠落や誤ったテキスト確定を起こさない。
- [x] GPU 資源が限られる環境でサービスを継続できるよう、以下の安全制約をすべて満たす。
    - 要求をまたいで GPU テンソル参照を無制限に保持しない（既存仕様どおり要求終了・発話確定・接続切断・例外時に確実に解放し、VRAM ピーク増加やリークを起こさない）。
    - `SINCRO_RECOGNIZER_PARTIAL_MODE` の 3 モード（`throttled` / `cpu` / `gpu`）、`SINCRO_RECOGNIZER_PRECISION`（`bf16` / `int8`）、アイドル CPU 退避および `prewarm` / `offload`、ならびに `SpeechRecognizerCPU`（Kodama）のいずれの構成でも破綻しないこと。
    - 共有推論スレッドのキュー滞留やアイドル復帰直後など過負荷・競合時には、追加の先行推論を行わず既存の通常確定認識へ安全に縮退してサービスを継続すること。
- [x] `recognition_execution` ログ（`queue_wait_ms`、`execution_ms`）および再利用有無を示す軽量な診断項目で、変更前後の確定時テール遅延を定量比較できるようにする。
- [x] [speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md) と [logging.md](../../../documents/design/infrastructure/logging.md) を同期する。

## 設計判断

- WebSocket / MessagePack 契約（`SpeechExtractorResult` / `SpeechRecognizerResult`）は変更しない。
- `SINCRO_RECOGNIZER_PARTIAL_MODE=cpu` や `cpu-chat` 構成において、発話中の GPU 負荷を 0 に保つ既存設計を壊さない（`cpu` モード時は既存の 1 回限りの GPU `prewarm` 予約を活かし、確定時のみ最小限の GPU 推論とする）。
- 確定時の音声保存（`RecognitionStorage`）は従来どおり完全な累積 PCM と補正後結果を 1 回だけ渡す契約を維持する。

## スコープ境界

- 対象: `sincromisor-server/sincro-recognizer/`、`sincromisor-server/speech-recognizer-nemo/`、`sincromisor-server/speech-recognizer-cpu/`（共通契約に影響する場合）、単体テスト、設計文書同期。
- 今回行わないこと: 音声認識モデル本体の変更、固有名詞辞書仕様の変更、投機的 LLM 生成の実装。

## 実装方針

- [partial_session.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/partial_session.py)、[parakeet_worker.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/parakeet_worker.py)、[confirmed_recognition.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_recognition.py)、[nemo_decoder.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/nemo_decoder.py) を確認し、確定要求が直前の認識済み有音末尾に無音のみを付加したケースを安全に判定できる境界を設計する。
- GPU テンソルや CPU 中間表現の生存期間を単一発話・単一接続の境界内に厳密に閉じ込め、発話完了・切断・例外・アイドル退避時に必ず破棄する。
- 過負荷時（推論キュー待機中や `throttled` 抑制中）は先行推論をスキップし、確定認識の本処理を優先する。

## 実装・確認結果

### 採用した確定時テール遅延削減方式

1. **単一発話内スナップショットの安全再利用（`gpu` / `throttled`）**: [confirmed_tail_cache.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_tail_cache.py) と [confirmed_snapshot_reuse.py](../../../sincromisor-server/speech-recognizer-nemo/src/speech_recognizer_nemo/confirmed_snapshot_reuse.py) により、直近の GPU 認識結果（内部数値スコア付き仮説）と、文脈補強・N-best 有効時のみ CPU メモリへ切り離したエンコード表現（`detach().to("cpu", copy=True)`、GPU テンソル非保持）を単一接続・単一発話内に限定して保持する。確定要求が直前の認識済み接頭辞（BLAKE2b 一致）に厳格無音（20ms 窓ごとに `peak <= 256` かつ `rms <= 64`、上限 4 秒）だけを付加した状態なら再エンコードを省いて昇格し、保留語がある場合のみ CPU 退避エンコードを一時的に推論デバイスへ載せて既存の文脈補強・N-best 再デコードを実行する。新しい有音（発話再開・語尾）が追加された場合は直ちに無効化し通常確定認識へフォールバックする。
2. **休止入り 1 回先行認識と過負荷自動縮退（`throttled` 限定）**: [recognition_connection.py](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognition_connection.py) と [recognizer_execution.py](../../../sincromisor-server/sincro-recognizer/src/sincro_recognizer/recognizer_execution.py) で、スロットルにより未認識の有音末尾が残った状態で 200ms 追加入力が途絶えた休止入り時、主実行スレッドに稼働・待機ジョブがなく GPU モデルが退避中でない場合だけ、独立コピーした累積 PCM を `execution_lane=primary_preconfirm` で 1 回先行認識する。キュー滞留・退避中・受付枠満杯時は例外にせず先行認識をスキップして通常確定認識へ安全に縮退し、`partial_mode=cpu` では発話中の GPU 負荷 0 と既存の 1 回限り `prewarm` 予約を維持する。
3. **過剰末尾無音トリミング（`cpu` モードを含む通常確定経路）**: キャッシュ未利用の確定認識では、300ms の安全マージンを残して 200ms 以上短縮できる過剰な末尾無音だけをモデル入力ビューから削り、`RecognitionStorage` には従来どおり完全な累積 PCM を 1 回だけ渡す。
4. **診断ログ拡張**: `recognition_execution` ログへ `execution_lane=primary_preconfirm` および `confirmed_reuse`（`none` / `reused` / `reused_redecode` / `trimmed`）、`preconfirmed`、`trimmed_samples` を追加した。

### 実行した確認コマンド

- `uv run --group dev ruff check` / `ruff format --check`（変更 Python ファイル群）: 通過。
- `uv run --group dev --group speech-recognizer-nemo --group sincro-recognizer ty check`: 通過（`# ty: ignore` なし）。
- `uv run --group dev --group sincro-recognizer pytest sincromisor-server/sincro-recognizer/tests/ -q`: 68 passed。
- `uv run --group dev --group speech-recognizer-cpu pytest sincromisor-server/speech-recognizer-cpu/tests/ -q`: 3 passed。
- `uv run --group dev --group speech-recognizer-nemo pytest sincromisor-server/speech-recognizer-nemo/tests/ -q`: 107 passed。
- `npm run tasks:check:structure`: `backend-structure: strict=9, warnings=0, failures=0`。
- `npm run format:md` / `npm run tasks:fixlinks -- --check`: 通過。
- コメント点検: PASS。
- 制約事項: 実 GPU 環境での Parakeet 実モデル（`bf16` / `int8`）による確定前後 E2E レイテンシ計測はローカル単体テスト環境では未実行。単体テストと診断ログにより、再エンコード回避（`encode` 呼出 0 回）・CPU 退避エンコード再利用・過剰末尾無音トリミング（入力長短縮）・3 モード両立・過負荷縮退・切断/確定時解放を検証済み。

## テスト

- `sincro-recognizer`、`speech-recognizer-nemo`、`speech-recognizer-cpu` の各パッケージで `ruff check`、`ruff format --check`、`ty check`、`pytest` を実行し、無音追加のみの確定・発話再開後の確定・辞書補正あり/なし・3 種の `partial_mode`・アイドル退避競合・切断時解放を検証する。
- `npm run tasks:check:structure` を実行する。

## ドキュメント同期の要否

要。確定認識の処理経路と診断項目が変わるため、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md) と [logging.md](../../../documents/design/infrastructure/logging.md) を同期する。

## 関連

- 依存タスク: [1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)
