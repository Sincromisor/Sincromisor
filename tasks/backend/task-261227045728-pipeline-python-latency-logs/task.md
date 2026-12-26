# Python音声処理サービスに1ターン遅延内訳の計測ログを追加する

## 背景 / 目的

音声パイプラインの応答遅延を改善するには、プロバイダや閾値を変更する前に、1ターンの待ち時間と処理時間の内訳を正確に把握する必要がある。現状のPython音声処理サービスは単体の完了時間ログを持つ一方、以下の区間が切り分けられない。

1. `SpeechExtractor` の最終発話サンプル（`last_speech`）から Smart Turn 開始・完了・確定までの実待機時間（20ms / 32ms 境界の160ms整列待ちを含む）。
2. `TextProcessor`（`MastraClient`）における初回トークン到達時間（TTFT: `text-delta` 初回受信）と、先頭句の句読点集約待ちの分離。現状の `conversation_processing.response_time` は先頭句送信時刻であり、LLM初動と句集約待ちが合算されている。
3. `VoiceSynthesizer` における要求受理から初回PCMチャンク送出までの時間（TTFA）。現状の `synthesis_operation` は合成全体の所要時間のみを記録している。

本タスクでは、既存の中央JSONLログ基盤へこれら3点の計測項目を追加し、後続の[1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)の前提を整える。

## 完了条件（受け入れ条件）

- [x] `SpeechExtractor` の `speech_endpoint`（または対応する確定ログ）に、最終発話位置からの無音待機サンプル長、Smart Turn 推論待ち時間、160ms整列による保留時間を区別して追える数値項目を追加する。
- [x] `TextProcessor` の `conversation_processing` または `agent_stream` に、要求開始から初回 `text-delta` 受信までの時間（`ttft_ms` 相当）を追加し、既存の先頭句送出時刻（`response_time`）と切り分けられるようにする。生成失敗・取消・空応答でも未到達を `null` として安全に記録する。
- [x] `VoiceSynthesizer` の逐次配信ログ（`synthesis_delivery` または `synthesis_processing`）に、要求受理から先頭データ区間（`sequence=0`）の WebSocket 送出完了までの時間（`ttfa_ms` 相当）を追加する。キャッシュ命中時と生成時の両方、および途中取消・失敗時の未送出（`null`）を正しく区別する。
- [x] いずれのログにも対話本文・音声・URL・認証情報を含めず、`SINCRO_LOG_CONVERSATION_ENABLED=false` / `SINCRO_LOG_SYNTHESIS_ENABLED=false` の内容記録制御を壊さない。
- [x] 計測ログの追加によって GPU 推論回数・VRAM 消費・同期ブロッキング処理を増やさず、GPU 資源が限られる環境でも既存の推論スループットとサービス継続性を維持する。
- [x] 変更したログ項目を [logging.md](../../../documents/design/infrastructure/logging.md)、[speech-extractor.md](../../../documents/design/backend/services/speech-extractor.md)、[text-processor.md](../../../documents/design/backend/services/text-processor.md)、[voice-synthesizer.md](../../../documents/design/backend/services/voice-synthesizer.md) へ同期する。

## 設計判断

- WebSocket / MessagePack 契約（`sincro-models`）は変更せず、既存の相関ID（`session_id`、`speech_id`、`sequence_id`、`connection_id`、`request_number`）と単調時計（`time.monotonic` / `time.perf_counter`）だけで区間時間を算出する。
- 既存のログイベント名・項目型との後方互換を保ち、新規項目は加算・追加のみとする。
- GPU モデルの再ロードや追加推論を伴う計測は行わない。

## スコープ境界

- 対象: `speech-extractor`、`text-processor`、`voice-synthesizer` の構造化ログ項目追加、単体テスト、設計文書同期。
- 今回行わないこと: Go 側（`sincro-rtc`）のログ追加、フロントエンド統計追加、VictoriaLogs 集計スクリプト作成、閾値やアルゴリズムの変更。

## 実装方針

- `speech-extractor`: [SpeechExtractorWorker.py](../../../sincromisor-server/speech-extractor/src/speech_extractor/SpeechExtractor/SpeechExtractorWorker.py) と [turn_state.py](../../../sincromisor-server/speech-extractor/src/speech_extractor/turn_state.py) で、確定時点の無音サンプル長および推論完了時刻から確定時刻までの整列待ちを単調時計で計測し、`speech_endpoint` へ数値項目を添える。
- `text-processor`: [mastra_client.py](../../../sincromisor-server/text-processor/src/text_processor/mastra_client.py) および [TextProcessorWorker.py](../../../sincromisor-server/text-processor/src/text_processor/TextProcessor/TextProcessorWorker.py) で初回 `text-delta` 受信時刻を保持し、TTFT と先頭句送信時刻を分離して記録する。
- `voice-synthesizer`: [VoiceSynthesizerWorker.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/VoiceSynthesizerWorker.py) と [stream_delivery.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/stream_delivery.py) で先頭チャンク送出完了までの経過時間を記録する。

## テスト

- 各 Python パッケージ（`speech-extractor`、`text-processor`、`voice-synthesizer`）で `ruff check`、`ruff format --check`、`ty check`、`pytest` を実行し、正常系・キャッシュ命中・取消・失敗・内容ログ無効時の出力形式を確認する。
- 変更ファイルに対し `npm run tasks:check:structure` を実行する。

## ドキュメント同期の要否

要。運用ログの診断項目が追加されるため、[logging.md](../../../documents/design/infrastructure/logging.md)、[speech-extractor.md](../../../documents/design/backend/services/speech-extractor.md)、[text-processor.md](../../../documents/design/backend/services/text-processor.md)、[voice-synthesizer.md](../../../documents/design/backend/services/voice-synthesizer.md) を同期する。

## 確認結果

- 変更・追加 Python 14 ファイルに対して `uv run --group dev ruff check`、`uv run --group dev ruff format --check` を実行し通過を確認。
- 変更本番 Python 8 ファイルに対して各サービス依存グループ付き `uv run --group dev --group <service> ty check` を実行し通過を確認。
- `pytest` は `speech-extractor`（40 passed, 3 skipped）、`text-processor`（61 passed）、`voice-synthesizer`（205 passed, 1 skipped）のすべてが通過。
- `npm run tasks:check:structure` は `backend-structure: strict=8, warnings=0, failures=0` で通過。
- 変更した設計文書4ファイルおよびタスク文書は Prettier 検査と `tasks:fixlinks --check` を通過。
- コメント点検: PASS。独立評価（[eval.md](eval.md)）: PASS。
