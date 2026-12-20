# 静的登録のchat・ログ基盤を共有consul-agentへ統合する

## 背景 / 目的

[動的登録サービス群の統合](../task-261220215659-migrate-dynamic-services-to-shared-consul-agent/task.md) の後に残る3つの専用エージェント（`consul-agent-chat`, `consul-agent-logs`, `consul-agent-logging`）は、`/consul/config/*.json` の静的読み込みによってサービスを登録している。

これらをプロファイル連動の軽量ワンショット登録コンテナ（`hashicorp/consul:2.1.0`, `restart: "no"`）経由で共有 `consul-agent` へ登録する方式へ移行し、専用エージェントを完全に廃止する。これにより、常駐するConsulクライアントエージェントを1ホスト1コンテナ・1ポート（TCP/UDP `8311`）へ統一する。

## 完了条件（受け入れ条件）

- [x] `compose/agent-server.yml` から `consul-agent-chat` と `consul-agent-chat-data` を削除し、`chat` プロファイル専用の軽量登録コンテナ `consul-chat-registrar` で `AgentServer`・`LlamaServer` を共有 `consul-agent` へ登録すること
- [x] `compose/logging.yml` から `consul-agent-logs` と `consul-agent-logs-data` を削除し、`full` / `logs` プロファイル専用の軽量登録コンテナ `consul-logs-registrar` で `SincroLogs` を共有 `consul-agent` へ登録すること（業務サービスが `victoria-logs` や `consul-logs-registrar` に依存しない契約を維持すること）
- [x] `compose/log-collector.yml` から `consul-agent-logging` と `consul-agent-logging-data` を削除し、収集プロファイル用の軽量登録コンテナ `consul-logging-registrar` で `SincroLogCollector`・`SincroLogObserver`・`SincroLogRouter` を共有 `consul-agent` へ登録すること
- [x] `configs/log-router.Caddyfile` の DNS リゾルバを `consul-agent:8600` へ変更すること
- [x] `compose/distributed.yml` から `consul-agent-chat`, `consul-agent-logs`, `consul-agent-logging` を削除し、`consul-logs-registrar` の `SINCRO_LOG_PUBLIC_HOST` を管理IPv4へ上書きすること（Consul関連の公開ポートが `8300`, `8301`, `8311` のみになること）
- [x] 登録された各サービスは対象コンテナ停止中も `critical` として保持され、再起動で `passing` へ戻り、`consul-agent` の `--force-recreate` 後も永続ボリュームから登録が維持されること
- [x] 関連テスト（`consul-compose.test.mjs`, `llama-compose.test.mjs`, `nemo-compose.test.mjs`, `logging-foundation.test.mjs`, `log-collector.test.mjs`, `log-multihost.test.mjs`, `log-diagnostics.test.mjs`）を更新し、実コンテナ統合テストを含めて通過すること

## 設計判断

- 登録コンテナには `consul-agent` と同一イメージ `hashicorp/consul:2.1.0` を用い、追加イメージ取得・Gossipノード・永続ボリューム・公開ポートを増やさない。
- `docker compose up -d --wait` では `restart: "no"` の単独終了（`exited (0)`）が失敗扱いになることを実機確認で検出したため、各登録コンテナは `restart: unless-stopped` の軽量シェルループ（初回登録完了で `/tmp/registered` を作成して `healthy` 化し、以後60秒ごとに再登録、`TERM`/`INT` で即終了）とした。これにより `--wait` との両立とボリューム消失後の自動再登録を兼ね備える。
- `CONSUL_HTTP_ADDR=http://consul-agent:8500` に対して `consul services register` で登録し、`deregister_critical_service_after` や終了時 `deregister` を行わないことで停止中も `critical` として保持する既存監視仕様を維持する。
- `AgentServer` / `LlamaServer` のサービス定義原本は既存の `Docker/agent-server/consul-service.json` と `Docker/agent-server/consul-llama-service.json` を再利用する。
- 不要になった `Docker/logging/start-consul.sh`・`Docker/logging/start-collector-consul.sh` は登録用スクリプト（`Docker/logging/register-logs.sh` / `Docker/logging/register-collector.sh` / `Docker/consul/register-files.sh`）へ整理し、旧ファイルを削除する。

## スコープ境界

- 本タスクで行うこと:
    - `chat`, `logs`, `log-collector` の3つの専用エージェント撤去とワンショット登録コンテナへの移行
    - `configs/log-router.Caddyfile`・`compose/distributed.yml`・登録スクリプト・テスト一式の更新と実コンテナ検証
- 本タスクで行わないこと:
    - 設計文書・運用ガイド・Dockerfile既定値の横断同期（次タスクで実施）

## 実装方針

- `Docker/logging/register-logs.sh`: `SINCRO_LOG_HOST` と `SINCRO_LOG_PUBLIC_HOST` を検証して一時JSONを生成し、`consul services register` を実行する。
- `Docker/logging/register-collector.sh`: `SINCRO_LOG_HOST` を検証して3サービス定義の一時JSONを生成し、`consul services register` を実行する。
- `compose/agent-server.yml`: `consul-chat-registrar` が既存の2 JSONを読み取り専用マウントし、`consul services register` で登録する。`agent-server` は `consul-agent`（`service_healthy`）と `consul-chat-registrar`（`service_completed_successfully`）を待つ。
- `scripts/tests/logging-foundation.test.mjs` / `log-collector.test.mjs` / `log-multihost.test.mjs` / `log-diagnostics.test.mjs`: 共有 `consul-agent` とワンショット登録コンテナの構成に合わせて更新し、隔離環境で実際に起動・停止・再作成復旧・ログ配送を検証する。

## テスト

- `node --test scripts/tests/consul-compose.test.mjs scripts/tests/llama-compose.test.mjs scripts/tests/nemo-compose.test.mjs scripts/tests/recognizer-layout-compose.test.mjs`（14件 PASS）
- `node --test scripts/tests/logging-foundation.test.mjs`（1件 PASS、`consul-agent` 再作成後の登録維持・DNS更新を含む）
- `node --test --test-concurrency=1 scripts/tests/log-collector.test.mjs scripts/tests/log-multihost.test.mjs scripts/tests/log-diagnostics.test.mjs`（3件 PASS、ホストバイナリ専用1件 SKIP）

## ドキュメント同期の要否

次タスク `task-261220215710-sync-docs-for-shared-consul-agent` で全設計文書・運用ガイドを一括同期する。
