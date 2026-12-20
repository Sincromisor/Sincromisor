# 動的登録サービス群を共有consul-agentへ統合する

## 背景 / 目的

[共有consul-agent基盤](../task-261220215654-shared-consul-agent-foundation/task.md) の導入に続き、すでにHTTP APIまたはConsul CLIで動的登録を行っている全サービス（音声処理パイプライン、フロントエンド、翻訳、日本語解析、Redis、SeaweedFS）を共有 `consul-agent` へ切り替える。

これにより、9つの専用 `consul-agent-*` コンテナ・永続ボリューム・Serf LANポート定義を撤去し、構成を大幅に簡素化する。

## 完了条件（受け入れ条件）

- [x] 以下の各Compose定義のConsul接続先と `depends_on` を共有 `consul-agent` へ切り替え、対応する専用 `consul-agent-*` サービスと名前付きボリュームを削除すること
    - `compose/frontend.yml`（`consul-agent-frontend` 削除）
    - `compose/speech-extractor.yml`（`consul-agent-extractor` 削除）
    - `compose/speech-recognizer.yml`（`consul-agent-recognizer` 削除）
    - `compose/speech-recognizer-cpu.yml`（`consul-agent-recognizer-cpu` 削除）
    - `compose/text-processor.yml`（`consul-agent-processor` 削除）
    - `compose/voice-synthesizer.yml`（`consul-agent-synthesizer` 削除）
    - `compose/japanese-analyzer.yml`（既定接続先と `depends_on` を `consul-agent` へ変更）
    - `compose/speech-translator.yml`（`consul-agent-translator` 削除）
    - `compose/redis.yml`（`consul-agent-redis` 削除）
    - `compose/s3.yml`（`consul-agent-s3` 削除、`consul-s3-registrar` の `CONSUL_HTTP_ADDR` を `http://consul-agent:8500` へ変更）
- [x] `configs/Caddyfile` の DNS リゾルバをすべて `consul-agent:8600` へ変更すること
- [x] `compose/recognizer-layouts/current.yml` および `compose/recognizer-layouts/cpu-chat.yml` から専用Consulエージェントの `!override` 定義を削除すること
- [x] `compose/distributed.yml` から撤去した9つの `consul-agent-*` ポート公開を削除すること
- [x] `examples/compose.env` の `SINCRO_ANALYZER_CONSUL_AGENT_HOST` を `consul-agent` へ更新すること
- [x] 影響するテスト（`consul-compose.test.mjs`, `recognizer-layout-compose.test.mjs`, `nemo-compose.test.mjs`, `frontend-consul-registration.test.mjs`）を更新し、すべて通過すること

## 設計判断

- Python（`ServiceDiscoveryReporter`）、Go（`sincro-rtc`）、シェルスクリプト（`frontend` / `redis` / `voicevox`）の登録IDはすでにホスト名・IP・ポートを含むため、共有エージェント上でも衝突しない。
- `consul-s3-registrar` の `SERVICE_ID` は複数ホスト構成を見据えて `seaweed-s3_${SINCRO_LOG_HOST:-local}` とし、ホスト単位で一意にする（`bandog` や参照側はサービス名 `SincroS3` を使うため契約を壊さない）。
- 静的登録を用いる3群（`chat`, `logs`, `log-collector`）は検証方法が異なるため次タスクへ分離する。

## スコープ境界

- 本タスクで行うこと:
    - 動的登録サービス群（9エージェント分）の `consul-agent` への統合と旧エージェント撤去
    - `configs/Caddyfile`、`compose/recognizer-layouts/*.yml`、`compose/distributed.yml`、`examples/compose.env`、関連テストの同期
- 本タスクで行わないこと:
    - `consul-agent-chat`, `consul-agent-logs`, `consul-agent-logging` の移行（次タスクで実施）
    - 設計文書・運用ガイドの横断同期（最終タスクで実施）

## 実装方針

- 各サービスの `SINCRO_CONSUL_AGENT_HOST` を `consul-agent`、`depends_on` を `consul-agent: { condition: service_healthy }` に統一する。
- `compose/recognizer-layouts/` は `speech-recognizer` と `speech-recognizer-cpu` のプロファイル切替だけを残す。
- 関連テストは共有 `consul-agent` を前提とした期待値へ更新する。

## テスト

- `node --test scripts/tests/consul-compose.test.mjs scripts/tests/recognizer-layout-compose.test.mjs scripts/tests/nemo-compose.test.mjs scripts/tests/frontend-consul-registration.test.mjs`（9件 PASS）
- `full`, `backend`, `frontend`, `analyzer`, `translate`, `external`, `s3` の各プロファイルで `docker compose --env-file examples/compose.env -f compose.yml config --quiet`（すべて PASS）

## ドキュメント同期の要否

後続の移行タスク完了後に `task-261220215710-sync-docs-for-shared-consul-agent` で設計文書・運用ガイドを一括同期する。本タスクでは実行設定例 `examples/compose.env` の該当キーのみ先行同期する。
