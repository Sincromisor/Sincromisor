# 独立japanese-analyzerサービスと任意プロファイルを撤去する

## 目的

[ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md) および先行の[同居Mecari既定化](../../backend/task-261231053121-colocate-mecari-in-voice-synthesizer/task.md)の完了を受け、不要になった独立 HTTP サービス `japanese-analyzer` コンテナ、任意プロファイル `analyzer`、Consul 登録・発見経路、および `voice-synthesizer` 側の HTTP 解析クライアント経路を撤去し、保守負債を解消する。

## 変更範囲

- 対象
    - `compose/japanese-analyzer.yml`、`compose.yml`、`compose/distributed.yml`（参照がある場合）、`examples/compose.env`
    - `Docker/japanese-analyzer/`、`scripts/` 内のイメージ公開・Compose 検査テストの同期
    - `sincromisor-server/japanese-analyzer/` の独立 HTTP サーバー・Consul 登録エントリポイント（`JapaneseAnalyzerProcess.py`、`query_api.py`、関連テスト。同居利用する解析ライブラリー本体 `src/japanese_analyzer/` は保持する）
    - `sincromisor-server/voice-synthesizer/src/voice_synthesizer/analyzer_client.py` 等の HTTP 経由探索・代替経路と関連テスト
    - 設計文書・運用ガイドの同期（[Compose設計](../../../documents/design/infrastructure/compose.md)、[Consul設計](../../../documents/design/infrastructure/consul.md)、[VoiceSynthesizer設計](../../../documents/design/backend/services/voice-synthesizer.md)、[JapaneseAnalyzer設計](../../../documents/design/backend/services/japanese-analyzer.md)、[設計索引](../../../documents/design/index.md)）
- 今回行わないこと
    - `japanese_analyzer` ライブラリー本体（`mecari_analyzer.py`、`kana_converter.py`、`text_normalizer.py`、`reading_dictionary.py`、`mecari/`）や `native/mecari_worker` の削除

## 完了条件

- [ ] 独立 `japanese-analyzer` コンテナ定義、`analyzer` プロファイル、`Docker/japanese-analyzer/Dockerfile`、および不要な環境変数を撤去し、`compose.yml` と `examples/compose.env` を同期する。
- [ ] `JapaneseAnalyzer` の独立 HTTP API・Consul 登録と、`voice-synthesizer` 側の HTTP 探索クライアント（`analyzer_client.py`）を削除し、同居解析経路へ一本化する。
- [ ] `npm run infra:test`、`npm run infra:test:compose`、および `japanese-analyzer` / `voice-synthesizer` の対象テスト・静的検査がすべて通過する。
- [ ] 関連する設計文書・索引から独立 HTTP サービスと `analyzer` プロファイルの現役記述を除き、同居ライブラリー構成へ同期する（リンク切れ 0）。

## 確認方法

- `uv run --group dev ruff check sincromisor-server/japanese-analyzer sincromisor-server/voice-synthesizer`
- `uv run --group dev ruff format --check sincromisor-server/japanese-analyzer sincromisor-server/voice-synthesizer`
- `uv run --group dev --group japanese-analyzer --group voice-synthesizer ty check sincromisor-server/japanese-analyzer sincromisor-server/voice-synthesizer`
- `uv run --group dev --group japanese-analyzer --group voice-synthesizer pytest sincromisor-server/japanese-analyzer/tests sincromisor-server/voice-synthesizer/tests`
- `npm run infra:test`、`npm run infra:test:compose`、`npm run tasks:check:structure`、`npm run tasks:fixlinks -- --check`、`npm run check:md`

## 関連

- 根拠 ADR: [ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md)
- 依存タスク: [voice-synthesizer同居のMecari解析と自動準備ビルドを既定化する](../../backend/task-261231053121-colocate-mecari-in-voice-synthesizer/task.md)
- 後継タスク: [japanese-analyzerにMecari自動準備ビルドを組み込み既定起動へ統合する](../task-261231054641-enable-japanese-analyzer-default-mecari/task.md)

## 置き換え理由（2026-12-31）

独立 `japanese-analyzer` サービスを自動準備ビルド付きで既定化する方針へ [ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md) を確定したため、独立サービスの撤去は不要となり後継タスクへ置き換え（`superseded`）とする。
