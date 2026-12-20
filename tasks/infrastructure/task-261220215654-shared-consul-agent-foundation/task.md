# ホスト単位の共有consul-agent基盤を導入しRTCを移行する

## 背景 / 目的

現状のDocker Compose構成は、サービスごとに専用の `consul-agent-*` コンテナ・永続ボリューム・Serf LAN gossipポート（TCP/UDP `8311`〜`8324`）を持つ構成となっている。これはConsul本来の「1ホストにつき1つのクライアントエージェント」という設計思想と合わず、単一ホストでの不要なプロセス・ボリューム・gossip負荷や、分散配置時のポート管理負担を招いている。

本タスクでは、全プロファイルが共用できる単一の `consul-agent` コンテナ基盤を導入し、先頭ポート `8311` を使用していた `sincro-rtc` を新エージェントへ切り替えて `consul-agent-rtc` を廃止する。他サービスの移行と文書横断同期は後続タスクへ分割し、段階的に安全へ移行する。

## 完了条件（受け入れ条件）

- [x] `compose/consul-agent.yml` と `Docker/consul/start-agent.sh` を新設し、`compose.yml` の `include` から読み込まれること
- [x] `consul-agent` が全運用プロファイル（`full`, `backend`, `external`, `rtc`, `frontend`, `chat`, `s3`, `logs`, `analyzer`, `translate`）で起動対象となり、`-node=agent-${SINCRO_LOG_HOST:-local}`、`-serf-lan-port=8311`、`-recursor=127.0.0.11` で起動すること
- [x] `Docker/consul/start-agent.sh` が不正な `SINCRO_LOG_HOST`（空文字や許容文字 `[a-zA-Z0-9_.-]` 以外）を起動前に拒否すること
- [x] `compose/sincro-rtc.yml` の接続先と `depends_on` を `consul-agent` へ切り替え、`consul-agent-rtc` と `consul-agent-rtc-data` を削除すること
- [x] `compose/distributed.yml` で `consul-agent` に管理IPv4の TCP/UDP `8311` を公開し、`consul-agent-rtc` 定義を削除すること
- [x] `scripts/tests/consul-compose.test.mjs` および起動スクリプトのテストが通り、`docker compose --env-file examples/compose.env -f compose.yml config --quiet` が成功すること

## 設計判断

- 共有エージェントのサービス名は `consul-agent`、永続ボリューム名は `consul-agent-data` とする。
- Serf LAN gossipポートは既存の先頭ポート `8311` を引き継ぎ、同居する `sincro-consul-server` の `8301` と衝突させない。
- ノード識別子には既存のホスト識別子 `SINCRO_LOG_HOST`（既定 `local`）を利用し、`agent-<SINCRO_LOG_HOST>` とする。新しい必須環境変数は追加しない。
- コンテナ名による内部サービス登録（後続タスクの `chat`・ログ基盤を含む）でもIP変化へ追随できるよう、`-recursor=127.0.0.11` を標準有効とする。

## スコープ境界

- 本タスクで行うこと:
    - 共有 `consul-agent` 基盤（`compose/consul-agent.yml`, `Docker/consul/start-agent.sh`）の追加
    - `compose/sincro-rtc.yml` と `compose/distributed.yml` の `consul-agent-rtc` 置換
    - `scripts/tests/consul-compose.test.mjs` の更新と起動スクリプト検証の追加
- 本タスクで行わないこと:
    - RTC以外のサービス（動的登録9エージェント・静的登録3エージェント）の移行（後続タスクで実施）
    - 設計文書・運用ガイド全体の横断同期（全移行完了後の `task-261220215710-sync-docs-for-shared-consul-agent` で実施）

## 実装方針

- `Docker/consul/start-agent.sh`: `Docker/logging/start-consul.sh` と同じ入力検証方式で `SINCRO_LOG_HOST` を検証し、`exec /usr/local/bin/docker-entrypoint.sh agent "$@" -node="agent-${SINCRO_LOG_HOST}" -recursor=127.0.0.11` を実行する。
- `compose/consul-agent.yml`: `hashicorp/consul:2.1.0`、`restart: unless-stopped`、`sincromisor-net`、`consul members` による死活確認を定義する。
- `compose/sincro-rtc.yml`: `--consul-agent-host consul-agent` と `depends_on.consul-agent` へ切り替える。
- `compose/distributed.yml`: `consul-agent-rtc` を `consul-agent`（`8311/tcp`, `8311/udp`）へ置き換える。

## テスト

- `node --test scripts/tests/consul-compose.test.mjs scripts/tests/nemo-compose.test.mjs scripts/tests/recognizer-layout-compose.test.mjs scripts/tests/llama-compose.test.mjs`（14件 PASS）
- `docker compose --env-file examples/compose.env -f compose.yml config --quiet`（PASS）
- `COMPOSE_PROFILES=rtc SINCRO_CONSUL_PUBLISH_HOST=192.0.2.10 docker compose --env-file examples/compose.env -f compose.yml -f compose/distributed.yml config --quiet`（PASS）

## ドキュメント同期の要否

後続の移行タスク完了後に `task-261220215710-sync-docs-for-shared-consul-agent` で設計文書・運用ガイドを一括同期するため、本タスク単独での文書更新は行わない。
