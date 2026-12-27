# Composeプロファイル整合とworker向けbandog監視・Node版・Vector秘匿を修正する

## 背景 / 目的

直近 10 日間のインフラ・Compose・依存更新タスクの横断監査で、以下の構成不整合と漏れが見つかった。

1. `compose/log-collector.yml` の 4 サービス（`vector`・`log-observer`・`log-router`・`consul-logging-registrar`）の `profiles` に `translate` と `analyzer` が抜けており、`COMPOSE_PROFILES=translate` や `analyzer` 単独構成で Fluentd 転送先が起動せずログ収集が機能しない。
2. `documents/design/infrastructure/compose.md` は `SINCRO_CHAT_BACKEND=worker` 時に `chat` プロファイルを外して `COMPOSE_PROFILES=full`（または `backend`）だけで起動できると案内しているが、`Docker/consul/bandog.sh` が `AgentServer` と `LlamaServer` を無条件に必須監視しているため `bandog` が永続 `unhealthy` になる。
3. Node.js を `26.15.1` へ更新した際（`task-261220234812`）、ルート `.node-version` が旧版 `26.12.1` のまま未更新。
4. `configs/vector.toml` の秘密情報マスク正規表現に `api_?key` が含まれていない（多層防御の補強）。

## 完了条件（受け入れ条件）

- [x] `compose/log-collector.yml` の 4 サービスすべての `profiles` に `translate` と `analyzer` を追加し、`documents/design/infrastructure/logging.md` の対応プロファイル一覧を同期する。`COMPOSE_PROFILES=translate` / `analyzer` 時にログ収集 4 サービスが含まれることを Compose テストで検証する。
- [x] `compose/consul-server.yml` から `bandog` へ `SINCRO_CHAT_BACKEND=${SINCRO_CHAT_BACKEND:-specialist}` を渡し、`Docker/consul/bandog.sh` で `specialist` / `family` 時は `AgentServer LlamaServer` を必須監視、`worker` 時は両サービスを必須監視対象から除外、未知値は失敗終了するようにする。`documents/design/infrastructure/consul.md`・`compose.md` を同期し、テストで検証する。
- [x] 分散配置の音声翻訳専用ホストで `sincro-consul-server` を重複起動しない手順（`compose/consul-server.yml` が単一ホスト単独起動向けに `translate` を含む前提と分散時の起動対象）を `documents/design/infrastructure/compose.md` に明記する。
- [x] `.node-version` を `26.15.1` へ更新する。
- [x] `configs/vector.toml` の秘密情報マスク正規表現へ `api_?key` を追加し、既存のログテストで回帰がないことを確認する。

## 変更範囲

- `compose/log-collector.yml`
- `compose/consul-server.yml`
- `Docker/consul/bandog.sh`
- `.node-version`
- `configs/vector.toml`
- `scripts/tests/`（`consul-compose.test.mjs`, 必要に応じ `runtime-shell-diagnostics.test.mjs` 等）
- `documents/design/infrastructure/logging.md`
- `documents/design/infrastructure/consul.md`
- `documents/design/infrastructure/compose.md`

## 確認方法

- `npm run infra:test`
- `npm run infra:test:compose`（環境制約がある項目は個別に実行し結果を記録）
- `npm run check:md`

## 関連

- 関連タスク: [Fluentdログ収集移行](../task-261221020406-journal-independent-log-collection/task.md)、[依存更新](../task-261220234812-refresh-images-and-dependencies/task.md)、[hermes-agent workerバックエンド](../../backend/task-261228000432-chat-worker-backend-hermes-adapter/task.md)

## 確認結果

- インフラ単体テスト22件、実Compose構成検査18件、Markdown 検査が通過。
- 既存のローカルVectorイメージを使った `vector test` は全21件通過。トップレベル・入れ子のAPIキー除去を同じ試験で確認した。一時コンテナは終了と同時に削除された。
- コメント点検: PASS。選択バックエンドに応じた監視条件を明記した。
