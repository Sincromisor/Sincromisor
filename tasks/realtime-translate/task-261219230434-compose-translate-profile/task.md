# speech-translator の Dockerfile・Compose translate プロファイルとモデル配置手順を整備する

## 背景 / 目的

[LIVoice CUDA エンジン](../task-261219230403-translator-livoice-cuda-engine/task.md) と [sincro-rtc の translate ブリッジ](../task-261219230408-sincro-rtc-translate-bridge/task.md) を Sincromisor の標準的な Docker Compose / Consul / ログ基盤へ組み込む。既存の `full,chat` や `backend` プロファイルの起動範囲・VRAM 消費を増やさず、独立した `translate` プロファイルとして起動・停止でき、ローカルでも分散配置でも一貫して運用できる構成を整備する。

## 完了条件（受け入れ条件）

- [x] **`Docker/speech-translator/Dockerfile` の作成**:
    - 既存の GPU サービス（[Compose設計のGPU基盤](../../../documents/design/infrastructure/compose.md#nemoのgpu基盤)）に揃え、CUDA 13 系ベースイメージ・非 root（UID 1001）・`uv sync --locked`・`--no-install-workspace` の2段階依存導入で構成する。
    - 必要なワークスペースメンバー（`sincro-config`, `sincro-models`, `speech-translator`）だけを配置し、モデル重みはイメージへ含めない。
- [x] **`compose/speech-translator.yml` と関連設定の同期**:
    - `profiles: [translate]` で起動する `speech-translator` サービスと専用 Consul エージェント（未使用の LAN gossip ポートを割り当て、[Consul設計](../../../documents/design/infrastructure/consul.md#複数ホストの接続設定) のポート表へ追記）を定義する。
    - GPU 予約、journald 非同期ログ、`/api/v1/SpeechTranslator/statuses` ヘルスチェック、モデルボリュームマウント（例: `volumes/translator-models:/opt/sincromisor/models/translator:ro`）、`SINCRO_TRANSLATOR_*` 環境変数を設定する。
    - ルート [compose.yml](../../../compose.yml)、[examples/compose.env](../../../examples/compose.env)、`compose/sincro-rtc.yml`、`compose/distributed.yml` を同期する。
    - 既定プロファイル（`full,chat`）および `bandog` 監視が `translate` 未起動時にも一切影響を受けないことを確認する。
- [x] **モデル取得・配置手順とインフラ設計文書の同期**:
    - [tencent/LIVoice-Simul-4B](https://huggingface.co/tencent/LIVoice-Simul-4B) の固定リビジョン取得手順（利用規約同意・事前配置または初期化スクリプト）、必要空き容量・VRAM の目安、EU 域内利用非意図の注記を [Compose設計](../../../documents/design/infrastructure/compose.md)・[Consul設計](../../../documents/design/infrastructure/consul.md)・[保存領域](../../../documents/design/infrastructure/storage.md) に同期する。
- [x] **Compose 検証と疑似エンジンでのコンテナ起動疎通**:
    - `docker compose config --quiet`（既定 `full,chat`）および `docker compose --profile translate config --quiet` がエラーなく解決すること。
    - `SINCRO_TRANSLATOR_ENGINE=fake` で `speech-translator` コンテナをビルド・起動し、`/api/v1/SpeechTranslator/statuses` の HTTP 200 と Consul の `SpeechTranslator?passing=true` 登録・停止時解除を確認する（確認後はルールに従い後片付けする）。

## 設計判断

- **独立プロファイル `translate`**: `japanese-analyzer` の `analyzer` プロファイルと同様に任意追加の独立プロファイルとし、`translate` を使わない利用者に約 15GB のモデル取得や追加 GPU メモリを要求しない。
- **モデル配置方式**: `LIVoice-Simul-4B` は利用規約同意を伴うため、自動取得を強制せず事前配置（ホストの `volumes/translator-models`）を基本手順とし、欠損時は起動時の明確なエラー（`model_not_found`）で案内する。

## スコープ境界

- 対象
    - `Docker/speech-translator/Dockerfile`（新設）
    - `compose/speech-translator.yml`（新設）
    - `compose.yml`、`compose/sincro-rtc.yml`、`compose/distributed.yml`、`examples/compose.env`
    - `documents/design/infrastructure/compose.md`、`consul.md`、`storage.md`
- 今回行わないこと
    - GHCR への月次公開ワークフローへの追加（必要になれば別タスク）
    - ブラウザーからの E2E 結合確認（次タスク）

## 実装方針

- 着手前に [Docker Compose管理ルール](../../../documents/rules/docker-compose.md) と該当する Docker 公式スキルを確認し、ディスク容量確認・作成物の追跡・終了後の後片付けを徹底する。
- 新規ポート番号は `compose/distributed.yml` および [Consul設計](../../../documents/design/infrastructure/consul.md) の既存一覧と重複しない値を選ぶ。

## テスト

- 構成検証（すべて通過）:
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`（既定 `full,chat` に `speech-translator` / `consul-agent-translator` が含まれないことを確認）
    - `COMPOSE_PROFILES=full,chat,translate docker compose --env-file examples/compose.env -f compose.yml config --services`（`speech-translator` と `consul-agent-translator` のみ追加されることを確認）
    - `COMPOSE_PROFILES=translate docker compose --env-file examples/compose.env -f compose.yml config --services`（`sincro-consul-server`, `consul-agent-translator`, `speech-translator` の3件を確認）
    - `compose/distributed.yml` を重ねた `config --quiet`（通過）
- 疑似エンジンでのコンテナ疎通確認（通過・後片付け済み）:
    - `SINCRO_TRANSLATOR_UV_GROUP=speech-translator SINCRO_TRANSLATOR_ENGINE=fake` で正規 Compose タグ `${SINCRO_REGISTRY_NAME}/speech-translator:latest` をビルド・起動し、`Healthy` 遷移と `GET /api/v1/SpeechTranslator/statuses` の HTTP `200`（`ready: true`, `engine: "fake"`, `busy: false`）を確認。
    - Consul の `SpeechTranslator?passing=true` 登録（ポート 8009・gossip 8324）および `stop speech-translator`（SIGINT）後の登録解除（`[]`）を確認。
    - 確認に使用した3コンテナを停止・削除済み（通常開発用の正規タグイメージのみ保持。CUDA 実推論グループ `speech-translator-cuda` でのフルビルドと実モデル VRAM 計測はモデル配置環境で実施）。
- 変更した Markdown の Prettier 検査および `npm run tasks:fixlinks -- --check`（通過）。
- 既存7 Python サービス用 Dockerfile への `speech-translator` ワークスペース宣言ファイル COPY 追加を確認済み。

## ドキュメント同期の要否

要（`documents/design/infrastructure/compose.md`、`consul.md`、`storage.md` および `examples/compose.env` を同期する）。

## 関連

- 先行タスク:
    - [speech-translator に LIVoice-Simul-4B（CUDA）エンジンと声色参照機能を実装する](../task-261219230403-translator-livoice-cuda-engine/task.md)
    - [sincro-rtc に translate モードのセッション経路と音声・テロップ同期出力を実装する](../task-261219230408-sincro-rtc-translate-bridge/task.md)
- 後続タスク: [translate モードの結合検証（疑似エンジンおよび実モデルによる翻訳・声色・テロップ・口形確認）](../task-261219230441-translate-e2e-verification/task.md)
