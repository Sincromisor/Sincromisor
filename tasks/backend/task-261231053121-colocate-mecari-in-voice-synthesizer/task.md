# voice-synthesizer同居のMecari解析と自動準備ビルドを既定化する

## 目的

[ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md) に基づき、`voice-synthesizer` プロセス内で `japanese_analyzer` ライブラリーと `mecari_worker` 子プロセスを直接利用する同居構成へ移行し、マルチステージビルドによる自動準備付きで既定化する。これにより、利用者が `docker compose up` だけで時刻・日付・分数・負号・固有名詞の誤読を抑えた音声合成を使えるようにする。

## 変更範囲

- 対象
    - `sincromisor-server/voice-synthesizer/`（`pyproject.toml` での `japanese-analyzer` 依存追加、設定モデル、`VoiceSynthesizer` / `VoiceSynthesizerWorker` への同居解析バックエンド統合、版別キャッシュ連携）
    - `Docker/voice-synthesizer/Dockerfile`（[task-261214021436](../task-261214021436-analyzer-deployment-and-cost-eval/artifacts/prepare.sh) で検証したマルチステージビルドによる `mecari_worker`・SHA-256 検証済みモデル・帰属資料の同梱）
    - `compose/voice-synthesizer.yml`、`examples/compose.env`（同居解析モード・固有名詞辞書パス・規則有効化の既定設定）
    - `sincromisor-server/voice-synthesizer/tests/`（同居 Mecari / 標準＋前処理 / 直接接続の切替、ワーカー異常終了時の 1 要求標準代替・キャッシュ非保存・自動再起動復帰の単体・結合試験）
    - 関連する設計文書（[VoiceSynthesizer設計](../../../documents/design/backend/services/voice-synthesizer.md)、[JapaneseAnalyzer設計](../../../documents/design/backend/services/japanese-analyzer.md)、[Mecari実行環境](../../../documents/design/backend/services/japanese-analyzer-mecari.md)）
- 今回行わないこと
    - 独立 `japanese-analyzer` コンテナ・任意プロファイル・Consul 発見経路の削除（後続タスク [task-261231053126-remove-standalone-japanese-analyzer](../../infrastructure/task-261231053126-remove-standalone-japanese-analyzer/task.md) で実施する）

## 完了条件

- [ ] `voice-synthesizer` が HTTP / Consul を経由せず、同一プロセス内で `MecariQueryAnalyzer`（既定）・`VoiceVoxStandardAnalyzer`（標準＋前処理）・直接接続を設定で切り替えられる。
- [ ] 同居 Mecari の子ワーカー異常終了時に、当該 1 要求のみ無調整の標準 `/audio_query` へ代替してキャッシュ保存を抑止し、次要求で子ワーカーを自動再起動して復帰することを試験で確認する。
- [ ] `Docker/voice-synthesizer/Dockerfile` がマルチステージビルドで `mecari_worker` と SHA-256 検証済みモデル・帰属資料を同梱し、手動ビルドや手動モデル配置なしでビルド・起動できる。
- [ ] `compose/voice-synthesizer.yml` と `examples/compose.env` の既定設定が同居 Mecari（共通前処理規則有効・辞書マウント対応）へ同期され、`docker compose --env-file examples/compose.env -f compose.yml config --quiet` と `npm run infra:test:compose` が通過する。
- [ ] 変更範囲の Python 検査（Ruff・ty・pytest）、`npm run tasks:check:structure`、ソースコメント点検、および設計文書同期を完了する。

## 確認方法

- `uv run --group dev ruff check sincromisor-server/voice-synthesizer`
- `uv run --group dev ruff format --check sincromisor-server/voice-synthesizer`
- `uv run --group dev --group voice-synthesizer --group japanese-analyzer ty check sincromisor-server/voice-synthesizer`
- `uv run --group dev --group voice-synthesizer --group japanese-analyzer pytest sincromisor-server/voice-synthesizer/tests`
- `npm run infra:test:compose`、`npm run tasks:check:structure`
- `docker compose build voice-synthesizer`（または対象ビルド検証）と、ビルド済みイメージ内での実モデル 1 発スモーク解析（[Docker Compose管理ルール](../../../documents/rules/docker-compose.md) に従い前後容量と一時作成物の回収を記録）

## 関連

- 根拠 ADR: [ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md)
- 先行タスク: [採用方針の再判断](../task-261214021440-analyzer-adoption-reassessment/task.md)、[配置形態とコスト比較](../task-261214021436-analyzer-deployment-and-cost-eval/task.md)
- 後継タスク: [japanese-analyzerにMecari自動準備ビルドを組み込み既定起動へ統合する](../../infrastructure/task-261231054641-enable-japanese-analyzer-default-mecari/task.md)

## 置き換え理由（2026-12-31）

`voice-synthesizer`（VOICEVOX 用）との責務・ビルド分離、別 TTS フレームワークへの差し替え容易性、および音声合成以外の他サービス連携を維持するため、独立 `japanese-analyzer` サービスを自動準備ビルド付きで既定化する方針へ [ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md) を確定した。本タスクは後継タスクへ置き換え（`superseded`）とする。
