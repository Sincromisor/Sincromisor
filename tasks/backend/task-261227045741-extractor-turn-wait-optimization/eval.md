# 評価: task-261227045741-extractor-turn-wait-optimization

## 判定

PASS

## 根拠

### 受け入れ条件・アルゴリズム精査

- `max_silence_ms` の既定値変更・設定化: `sincro-rtc` に `ExtractorSilenceConfig`（`--extractor-chat-max-silence-ms` / `--extractor-sincro-max-silence-ms`、`SINCRO_EXTRACTOR_CHAT_MAX_SILENCE_MS` / `SINCRO_EXTRACTOR_SINCRO_MAX_SILENCE_MS`、既定 `chat=800` / `sincro=600`、安全範囲 `1..3000`）が追加され、`examples/compose.env`・`compose/sincro-rtc.yml`・[compose.md](../../../documents/design/infrastructure/compose.md)・[speech-extractor.md](../../../documents/design/backend/services/speech-extractor.md)・[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)・[speech-extractor/README.md](../../../sincromisor-server/speech-extractor/README.md) が整合している。`task.md` の比較表（12 ターンおよび 6 ターン短中）に基づき、途中確定数と推論回数を悪化させない `800ms`（`chat`）採用・`600ms`（`sincro`）維持、および合成対照の限界明記が確認できた。
- 160ms 整列待ち改善のエッジケース精査（[SpeechExtractorWorker.py](../../../sincromisor-server/speech-extractor/src/speech_extractor/SpeechExtractor/SpeechExtractorWorker.py)）:
    - 未分類端数に発話再開が含まれる場合の拒否: `confirmation_target = state.position + remainder_size` により端数が VAD を通過する最初の 32ms 境界まで確定を保留し、再開検出時は `state.accepts(token)` が `False` となって旧推論結果（`model_complete`・`inference_failed` 双方）を拒否する。2 フレーム投入後（新端数 256 残存時点）での拒否も単体テストで確認済み。
    - `remainder == 0` 即時確定: `_wait_frame_or_pending` の `asyncio.wait(..., FIRST_COMPLETED)` により推論完了時に即座に起床し、次の 20ms フレームを待たずに確定することを確認した。
    - `next_frame_task` の取りこぼし・キャンセル安全性: 推論が先に完了しても `next_frame_task` を破棄せず次回反復で再利用するためフレーム取りこぼしがない。また、初回評価で指摘した取り消し時リークは、`next_frame_task` の生成と `finally` での回収を `_consume` に一元化したことで解消され、回帰テスト（`test_cancel_while_waiting_for_pending_inference_leaks_no_tasks`）で `Queue.get` タスクの非残存を確認した。
    - `silence_limit` の独立性: `while remainder.size >= 512:` 内で `state.silence >= state.MAX_SILENCE` を検査し、`confirmation_target` や `remainder` に依存せず 3,000ms 上限で確定する動作を確認した。
    - Smart Turn キュー上限超過時の縮退: `ModelExecution.run` の上限超過例外を `_predict` で捕捉して `inference_failed` へ縮退し、接続を継続できることを単体テストで確認した。

### テスト・静的検査の独立実行結果

- Python（`speech-extractor`）:
    - `uv run --group dev ruff check` / `ruff format --check`（変更 4 ファイル）: 通過。
    - `uv run --group dev --group speech-extractor ty check .../SpeechExtractorWorker.py`: 通過（`endpoint_evaluation.py` の診断 3 件はいずれも既存の任意グループ `endpoint-evaluation` 依存 `mediapipe` のみ）。
    - `uv run --group dev --group speech-extractor pytest sincromisor-server/speech-extractor/tests/ -v`: 45 passed, 3 skipped。
- Go（`sincro-rtc`）:
    - `gofmt -l .`（出力空）、`go vet ./...`: 通過。
    - `go test -race -count=1 ./internal/config/... ./internal/pipeline/...`: 全パッケージ通過（`NewSetFactory` 経由の `ExtractorSilence` 伝播と範囲外拒否テストを含む）。
- Compose・構造・Markdown・コメント・公開境界:
    - `npm run infra:test:compose`: 16 passed, 0 failed。
    - `npm run tasks:check:structure`: `backend-structure: strict=11, warnings=0, failures=0`。
    - `node_modules/.bin/prettier --check`（変更 Markdown 6 ファイルおよび本 `eval.md`）: 通過。
    - コメント品質（[source-comments.md](../../../documents/rules/source-comments.md)）: `next_frame_task` の所有権コメント・`_wait_frame_or_pending`・`_finish` の docstring（端数検証待ち）とも実挙動と一致している。
    - 文書同期: [logging.md](../../../documents/design/infrastructure/logging.md) の `alignment_wait_ms` 記述および [speech-extractor/README.md](../../../sincromisor-server/speech-extractor/README.md) の `--max-silence-ms` 既定値記述を含め、関連文書がすべて一致している。
    - 公開境界（[publication-boundary.md](../../publication-boundary.md)）: 非公開環境情報・機密情報・実録音の混入なし。

## 残課題

なし
