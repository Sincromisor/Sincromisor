# voice-synthesizerの日本語解析障害時の復帰とキャッシュ運用を改善する

## 目的

[ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md) に基づき独立 `japanese-analyzer` サービスを既定利用するにあたり、[task-261214021436](../task-261214021436-analyzer-deployment-and-cost-eval/task.md) の障害試験で明らかになったクライアント側の課題（HTTP 読取タイムアウト時の 30 秒待機、および 1 回の 503／タイムアウトで同一 WebSocket 接続の終了まで直接接続へ固定されキャッシュも全停止する挙動）を改善する。

## 変更範囲

- 対象
    - `sincromisor-server/voice-synthesizer/src/voice_synthesizer/analyzer_client.py`
    - `sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/`（クエリ取得先・キャッシュ条件の連携箇所）
    - `sincromisor-server/voice-synthesizer/src/voice_synthesizer/models/VoiceSynthesizerProcessArgument.py`（必要なタイムアウト・再試行間隔設定がある場合）
    - `sincromisor-server/voice-synthesizer/tests/`（タイムアウト、503 後の時限復帰、代替音声の解析キャッシュ非混入、接続終了時の資源解放の単体試験）
    - [VoiceSynthesizer設計](../../../documents/design/backend/services/voice-synthesizer.md)（障害時挙動・時限復帰・タイムアウト契約の同期）
- 今回行わないこと
    - `japanese-analyzer` コンテナの自動準備ビルドや Compose プロファイル変更（[task-261231054641-enable-japanese-analyzer-default-mecari](../../infrastructure/task-261231054641-enable-japanese-analyzer-default-mecari/task.md) で実施する）

## 完了条件

- [x] `japanese-analyzer` への HTTP クエリ取得タイムアウト（接続・読取り）を会話の応答性を著しく損なわない上限へ見直し、設定可能または明示定数で管理する（VOICEVOX 本体の音声合成タイムアウトとは分離する）。
- [x] 一過性の 503・接続不能・タイムアウト発生時に、当該要求は即座に直接接続へ代替しつつ、同一 WebSocket 接続内でもクールダウン経過後の発話境界で `JapaneseAnalyzer` の再探索と版照合を行い自律復帰できるようにする。
- [x] 障害代替中・未復帰中の音声が解析版キャッシュへ誤保存されない契約を維持しつつ、直接接続代替時のキャッシュ扱い（直接用キャッシュの参照・保存可否または明示的抑止理由）を実装と設計文書で一貫させる。
- [x] 構造化ログ（`synthesis_query_fallback` 等、本文・カナ・URL なし）で代替発生・クールダウン中スキップ・自律復帰を観測できるようにする。
- [x] 対象テスト（Ruff・ty・pytest）、`npm run tasks:check:structure`、ソースコメント点検、および設計文書同期を完了する。

## 確認結果

- **設計と実装の要点**:
    - `AnalyzerClientConfig` および `VoiceSynthesizerProcessArgument` に分離した解析用タイムアウト（`SINCRO_SYNTHESIZER_ANALYZER_CONNECT_TIMEOUT` 既定 `1.5` 秒、`SINCRO_SYNTHESIZER_ANALYZER_READ_TIMEOUT` 既定 `3.0` 秒）と再探索クールダウン（`SINCRO_SYNTHESIZER_ANALYZER_RECOVERY_COOLDOWN` 既定 `15.0` 秒）を追加し、VOICEVOX 本体の `(5, 30)` 上限から分離した（`compose/voice-synthesizer.yml`、`examples/compose.env` も同期）。
    - 503・接続不能・タイムアウト発生時は古い接続先と版を破棄してクールダウンへ入り、クールダウン中または直近で直接代替した発話（同一 `speech_id`）の途中チャンクではスキップし、クールダウン経過後の新しい発話境界で再探索と `/statuses` 版照合を行う。自律復帰ログ（`synthesis_query_recovery`）は `/statuses` 通過直後のフラッピングによる偽復帰を避けるため、実解析成功（`stage=audio_query`）または解析版キャッシュ命中（`stage=cache`）で確定する。復帰時も接続の `ExitStack` 所有の単一 `Session` を再利用する。
    - 障害代替中・未復帰中は解析版キャッシュへの混入防止に加え、直接用キー空間との混在を避けるため Redis・S3 双方の参照・保存を明示的に抑止し、自律復帰後に解析版キャッシュを再開する方針を実装と [VoiceSynthesizer設計](../../../documents/design/backend/services/voice-synthesizer.md) で一貫させた。
- **検証結果**:
    - `uv run --group dev ruff check`（変更ファイルすべて）、`ruff format --check`、`ty check`、`npm run tasks:check:structure`（`backend-structure: strict=7, warnings=0, failures=0`）、`npm run check:md`、`npm run tasks:fixlinks -- --check`、`docker compose --env-file examples/compose.env -f compose.yml config --quiet`、`npm run infra:test:compose`（18/18）すべて通過。
    - `pytest sincromisor-server/voice-synthesizer/tests`: 関連スイート（`test_analyzer_client.py`、`test_synthesizer_process_argument.py`、`test_analysis_cache.py`、`test_cache_writer.py`、`test_voicevox_session.py`、`test_speech_pacing.py`、`test_streaming_audio.py`）すべて通過。全量実行では変更対象外の既存 `test_blocking_work.py::test_real_worker_websocket_delayed_http_and_close[False-False]` 1 件のみ既存の非同期クローズ競合で失敗、中央ログ結合専用 1 件スキップ。
    - コメント点検: PASS（独立サブエージェントによるレビュー指摘 2 点—クールダウン中に代替開始した別発話の途中切替防止と、`/statuses` 成功直後の `audio_query` 失敗時の偽復帰ログ防止—を反映済み）。

## 確認方法

- `uv run --group dev ruff check sincromisor-server/voice-synthesizer`
- `uv run --group dev ruff format --check sincromisor-server/voice-synthesizer`
- `uv run --group dev --group voice-synthesizer ty check sincromisor-server/voice-synthesizer`
- `uv run --group dev --group voice-synthesizer pytest sincromisor-server/voice-synthesizer/tests`
- `npm run tasks:check:structure`、`npm run check:md`、`npm run tasks:fixlinks -- --check`

## 関連

- 根拠 ADR: [ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md)
- 先行タスク: [配置形態とコスト比較](../task-261214021436-analyzer-deployment-and-cost-eval/task.md)、[採用方針の再判断](../task-261214021440-analyzer-adoption-reassessment/task.md)
- 関連タスク: [japanese-analyzerにMecari自動準備ビルドを組み込み既定起動へ統合する](../../infrastructure/task-261231054641-enable-japanese-analyzer-default-mecari/task.md)
