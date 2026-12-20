# speech-translatorのアイドル時CPU退避で待機中VRAM消費を抑える

## 背景 / 目的

`speech-translator`（LIVoice-Simul-4B）は量子化ありでも単体約 8〜15 GiB の VRAM を消費する。単一ホストで `full,chat,translate` を同時に立ち上げている場合、`translate` モードを使っていない間（`chat` / `sincro` 利用中や待機中）も巨大なモデル重みが VRAM を占有し続け、他サービスやブラウザーと激しく競合する。

無通信待機中にモデル重みと音声デコーダ（CosyVoice 等）をホストメモリ（CPU RAM）へ退避し、次の `translate` セッション開始時に GPU へ戻す仕組みを導入すれば、復帰はホスト RAM から GPU への転送のみ（1〜数秒程度）で済み、ユーザー体験への悪影響を抑えつつ待機中の VRAM を 7〜14 GiB 規模で解放できる。ホスト RAM の余裕や即応性の要件は環境ごとに異なるため、秒数設定（`0` で常駐維持）で柔軟に切り替えられるようにし、サーバーサイドの既定値は節約寄りとする。

## 完了条件（受け入れ条件）

- [x] **アイドル時 CPU 退避設定の追加**:
    - [process_argument.py](../../../sincromisor-server/speech-translator/src/speech_translator/models/process_argument.py) に `--idle-offload-seconds` / `SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS`（非負整数、`0` で常駐維持、既定 `300` 秒）を追加し、負数・非整数は起動エラーとする。
    - `fake` エンジン選択時は退避処理による不要な `torch` 読み込みや失敗を起こさない。
- [x] **排他ワーカー統合と全量子化方式での安全な退避・復帰**:
    - [worker.py](../../../sincromisor-server/speech-translator/src/speech_translator/worker.py) の既存排他ロック（`_lock`）と単一推論スレッド（`_executor`）上で退避・復帰・セッション処理を直列化し、セッション実行中の退避や二重転送を起こさない。
    - 起動完了またはセッション終了から設定秒数だけ非アクティブが続いた場合のみ、モデル本体および付属 `speech_decoder`（CosyVoice / Matcha-TTS 等）を CPU へ退避し、`torch.cuda.synchronize()`・`gc.collect()`・`torch.cuda.empty_cache()` でキャッシュを回収する。退避中も `GET /api/v1/SpeechTranslator/statuses` は準備完了（HTTP 200、`ready: true`）を維持する。
    - 次のセッション開始時（`open()`）に自動で GPU へ復帰させる。`bf16` に加えて `thinker-int8` / `thinker-int4` / `int4`（`torchao` の `TILE_PACKED_TO_4D` 量子化テンソルを含む）での CPU⇄GPU 往復可否を実機検証し、直接 `.to("cpu")` が非対応なテンソル表現がある場合は該当箇所の安全な退避方式（対応する範囲のみ退避、または再配置方針）を確定して記録する。
    - 退避中または復帰途中の新規接続・キャンセル・プロセス終了（`shutdown()`）でデッドロックや GPU テンソル参照残存を起こさない。退避・復帰イベントと所要時間を秘匿規則（本文・音声・声色データを含めない）に沿って構造化ログへ記録する。
- [x] **テストと実モデル確認**:
    - モデル不要の単体テスト（引数検証、アイドル経過での退避、新規接続によるタイマー解除と復帰、退避中の終了処理、無効時 `0` の非発火、`fake` エンジン非干渉）を追加し、`ruff` / `ty` / `pytest -m "not model"` を通過する。
    - CUDA 実機で `bf16` および採用中の量子化方式（少なくとも `int4` または `thinker-int4`）について、退避前 VRAM → 退避後 VRAM（CUDA コンテキスト残存分を含む）→ 再接続時の復帰所要時間と 4 方向・声色参照の正常動作を計測・確認する。
- [x] **Compose・Dockerfile・設定例・設計文書の同期**:
    - [compose/speech-translator.yml](../../../compose/speech-translator.yml)、[Docker/speech-translator/Dockerfile](../../../Docker/speech-translator/Dockerfile)、[examples/compose.env](../../../examples/compose.env)、[speech-translator.md](../../../documents/design/backend/services/speech-translator.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[README.md](../../../README.md) に新設定・既定値・ホスト RAM 要件・復帰遅延目安・無効化方法（`0`）を同期する。

## 設計判断

- **サーバーサイド節約寄り既定値と環境別柔軟性**: 既定値は `300` 秒（5 分無通信で退避）とし、`translate` 連続利用中の誤発火を避けつつ他モード利用時や待機中の VRAM を解放する。ホスト RAM が少ない環境や初回復帰 1〜数秒の待ちを許容しない環境では `0` で常駐維持できる。
- **量子化テンソル往復の検証義務**: [livoice_engine.py](../../../sincromisor-server/speech-translator/src/speech_translator/livoice_engine.py) が導入した `torchao` の INT4（`TILE_PACKED_TO_4D`）および INT8 テンソルは PyTorch 標準 Tensor と異なるサブクラスであるため、モックだけで済ませず実機で `.to("cpu")` → `.to("cuda")` の整合と退避後 VRAM を必ず検証する。
- **排他・キャンセル不変条件**: 退避処理が走っている最中に新規セッションが到着した場合、`TranslatorWorker._lock` と `busy_timeout`（必要に応じ復帰待ち上限との関係を確認）により安全に順序づけ、解放中のセッションを壊さない。
- **通信契約の非破壊**: WebSocket 契約（[speech-translator-websocket.md](../../../documents/design/contracts/speech-translator-websocket.md)）と `sincro-rtc` 側の挙動は変更しない。

## スコープ境界

- 対象
    - `sincromisor-server/speech-translator/`（設定、エンジン退避・復帰、排他ワーカータイマー、テスト）
    - `compose/speech-translator.yml`、`Docker/speech-translator/Dockerfile`、`examples/compose.env`
    - `documents/design/backend/services/speech-translator.md`、`documents/design/infrastructure/compose.md`、`README.md`
- 今回行わないこと
    - `sincro-rtc` やフロントエンドの仕様変更
    - 子プロセス再起動による CUDA コンテキストの完全破棄
    - `speech-recognizer` 側のアイドル退避（別タスク [GPU音声認識のアイドル時CPU退避で待機中VRAM消費を抑える](../../backend/task-261220051201-recognizer-nemo-idle-cpu-offload/task.md) で扱う）

## 実装方針

- [engine.py](../../../sincromisor-server/speech-translator/src/speech_translator/engine.py) の `TranslationEngine` 境界に任意実装の `offload_to_cpu()` / `ensure_ready()`（または `fake` 側 no-op）を設け、`LIVoiceEngine` が自身のデバイス状態と `speech_decoder` / `SileroFrameVad` の配置を一元管理する。
- [worker.py](../../../sincromisor-server/speech-translator/src/speech_translator/worker.py) で、起動完了後および `session()` 解放後にアイドルタイマーをセットし、タイマー発火時は `_lock` が空いている場合のみ `_executor` へ退避を投入する。`shutdown()` 時はタイマー停止後に `_executor` を回収する。

## テスト

- 静的検査・型検査・モデル不要単体テスト:
    - `uv run --offline --locked --group dev ruff check sincromisor-server/speech-translator`
    - `uv run --offline --locked --group dev ruff format --check sincromisor-server/speech-translator`
    - `uv run --offline --locked --group dev --group speech-translator ty check sincromisor-server/speech-translator`
    - `uv run --offline --locked --group dev --group speech-translator pytest sincromisor-server/speech-translator/tests -m "not model" -v`
- Compose 構文確認:
    - `COMPOSE_PROFILES=translate docker compose --env-file examples/compose.env -f compose.yml config --quiet`
- 実モデル確認:
    - 短いアイドル秒数（例: 5 秒）で実モデル起動 → 退避後 VRAM 計測 → セッション開始時の復帰時間・訳文/音声出力・連続入力追従を確認する。

## ドキュメント同期の要否

要。設定項目・既定値・ホスト RAM 目安・復帰遅延・無効化方法を [speech-translator.md](../../../documents/design/backend/services/speech-translator.md)、[compose.md](../../../documents/design/infrastructure/compose.md)、[examples/compose.env](../../../examples/compose.env)、[README.md](../../../README.md) へ同期した。

## 確認結果

- 技術検証（`torchao` 往復および LIVoice 内部キャッシュ調査）:
    - `torchao` の `Int8Tensor` および `Int4TilePackedTo4dTensor`（`TILE_PACKED_TO_4D`）の単体 `.to("cpu") → .to("cuda:0")` 往復を実機確認し、いずれも `max_diff=0.0`（ビット完全一致）を確認。
    - LIVoice 本体は `model.__dict__["_thinker_static*"]` および `talker.__dict__["_decode_graphs" / "_trial_second_graph"]` に CUDA Graph と静的 KV キャッシュ（約 800 MiB）を保持し、また `speech_decoder`（CosyVoice `flow`/`hift`）は `object.__setattr__` で外付けされていることを特定。退避前に CUDA Graph キャッシュを破棄し、`speech_decoder` を明示的に CPU へ移す実装により、残存 VRAM 解放と復帰後の正常推論を両立した。
- 静的検査・型検査・単体テスト:
    - `ruff check` / `ruff format --check`: 0 件（合格）
    - `ty check sincromisor-server/speech-translator/...`: 合格
    - `pytest sincromisor-server/speech-translator/tests -m "not model" -v`: 76 passed, 1 deselected
    - `COMPOSE_PROFILES=translate docker compose --env-file examples/compose.env -f compose.yml config --quiet`: 合格
- 実モデル確認（RTX 5060 Ti、`volumes/translator-models`、`idle_offload_seconds=3.0`、`PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True`）:
    - `bf16`: 退避前 `15930 MiB`（`alloc=14438 MiB`）→ 退避後 `1616 MiB`（`alloc=320 MiB`、**`-14314 MiB` 解放**）。復帰転送 `6573 ms`、復帰後 `ja2en` は退避前と文字数・音声バイト数が完全一致（`text_len=43, audio_bytes=126720`）。
    - `thinker-int4`: 退避前 `11765 MiB`（`alloc=9498 MiB`）→ 退避後 `2121 MiB`（`alloc=128 MiB`、**`-9644 MiB` 解放**）。復帰転送 `3955 ms`、復帰後 `ja2en` 完全一致（`text_len=65, audio_bytes=230400`）に加え `en2ja`・`ja2ja`・`en2en`・固定声色参照（`voice_sample` 2 秒）のすべてで正常訳文・音声出力を確認。
    - `int4`: 退避前 `9270 MiB`（`alloc=7566 MiB`）→ 退避後 `1486 MiB`（`alloc=64 MiB`、**`-7784 MiB` 解放**）。復帰転送 `4143 ms`、CUDA Graph 再構築込みの `connect→ready` は `6196 ms`（`sincro-rtc` の 10 秒上限内）、復帰後 `ja2en` 完全一致（`text_len=49, audio_bytes=149760`）。
- Codex 差分レビュー: P1 なし。指摘のあった `aclose()` と進行中セッション解放の排他待機、`asyncio.gather(..., return_exceptions=True)` による退避例外の確実な回収、`"partial"` 状態の導入による途中失敗からの両方向回復、復帰直後 `_make_session()` 失敗時のロールバック、および関連単体テストをすべて反映済み。
- 未実行事項: `thinker-int8` の実モデル E2E 通し計測は未実行（`Int8Tensor` 単体の CPU⇄GPU ビット完全一致および `bf16`/`thinker-int4`/`int4` 実機 E2E で確認済み）。

## 関連

- 関連タスク: [GPU音声認識のアイドル時CPU退避で待機中VRAM消費を抑える](../../backend/task-261220051201-recognizer-nemo-idle-cpu-offload/task.md)
- 関連タスク: [LIVoice-Simul-4B（CUDA）へ採用した量子化オプションを組み込み設定・Docker・設計を同期する](../task-261220035111-livoice-cuda-quantization-impl/task.md)
