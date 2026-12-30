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

- [ ] `japanese-analyzer` への HTTP クエリ取得タイムアウト（接続・読取り）を会話の応答性を著しく損なわない上限へ見直し、設定可能または明示定数で管理する（VOICEVOX 本体の音声合成タイムアウトとは分離する）。
- [ ] 一過性の 503・接続不能・タイムアウト発生時に、当該要求は即座に直接接続へ代替しつつ、同一 WebSocket 接続内でもクールダウン経過後の発話境界で `JapaneseAnalyzer` の再探索と版照合を行い自律復帰できるようにする。
- [ ] 障害代替中・未復帰中の音声が解析版キャッシュへ誤保存されない契約を維持しつつ、直接接続代替時のキャッシュ扱い（直接用キャッシュの参照・保存可否または明示的抑止理由）を実装と設計文書で一貫させる。
- [ ] 構造化ログ（`synthesis_query_fallback` 等、本文・カナ・URL なし）で代替発生・クールダウン中スキップ・自律復帰を観測できるようにする。
- [ ] 対象テスト（Ruff・ty・pytest）、`npm run tasks:check:structure`、ソースコメント点検、および設計文書同期を完了する。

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
