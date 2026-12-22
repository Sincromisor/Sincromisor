# 共有consul-agent構成へ設計文書・運用ガイド・既定値を同期する

## 背景 / 目的

[共有consul-agent基盤](../task-261220215654-shared-consul-agent-foundation/task.md) から [静的登録の移行](../task-261220215705-migrate-static-services-to-shared-consul-agent/task.md) までで、Docker Compose上の全サービスが1ホスト1つの共有 `consul-agent`（TCP/UDP `8311` 固定）へ統合された。

本タスクでは、現在有効な設計文書・運用ガイド・設定例コメント・Dockerfile内の既定 `SINCRO_CONSUL_AGENT_HOST` を新構成へ同期し、既存環境から移行する際の破壊的変更（旧エージェント停止・公開ポート整理）を明記する。

## 完了条件（受け入れ条件）

- [x] 現在有効な設計文書と運用ガイドから旧 `consul-agent-*`・ポート `8312`〜`8324` の前提を除去し、共有 `consul-agent`（1ホスト1エージェント、TCP/UDP `8311`、ノード名 `agent-<SINCRO_LOG_HOST>`、軽量登録コンテナ）の仕様および既存環境からの移行手順を同期すること
    - `documents/design/infrastructure/consul.md`
    - `documents/design/infrastructure/compose.md`
    - `documents/design/infrastructure/logging.md`
    - `documents/design/backend/services/speech-translator.md`
    - `documents/guides/network-deployment.md`
    - `documents/guides/logging.md`
- [x] `examples/compose.env` のプロファイル説明やコメントを共有 `consul-agent` 構成へ揃えること
- [x] 各 `Docker/*/Dockerfile` の既定 `ENV SINCRO_CONSUL_AGENT_HOST` を `consul-agent` へ統一し、関連テストの表記も整合させること
- [x] 変更したMarkdownが `prettier --check` および `npm run tasks:fixlinks -- --check` を通ること
- [x] 現在有効な文書・Compose定義に旧 `consul-agent-*` 参照が残っていないこと（`documents/design/archive/` と `documents/migration/` の履歴記録を除く）

## 設計判断

- 公開ポートの変更（TCP/UDP `8312`〜`8324` の廃止と `8311` への統一）および旧 `consul-agent-*` コンテナ・ボリュームの廃止は既存分散環境への破壊的変更として明示し、移行手順（旧コンテナの停止・`compose/distributed.yml` の再反映）を `documents/design/infrastructure/consul.md` と `documents/guides/network-deployment.md` に記録する。
- `documents/design/archive/` や `documents/migration/` 配下の過去履歴は書き換えない。

## スコープ境界

- 本タスクで行うこと:
    - 現在有効な設計文書・運用ガイド・`examples/compose.env` のコメント同期
    - `Docker/*/Dockerfile` の既定 `SINCRO_CONSUL_AGENT_HOST` 統一（設定整合のみで不要な全イメージ再ビルドは行わない）
    - Markdown整形・リンク検査・残存参照チェック
- 本タスクで行わないこと:
    - Consul Serverの3台HA化やACL/TLS導入など、将来スケール向けの別機能追加

## 実装方針

- `documents/rules/coding-md.md` に従い、常体・簡潔な日本語・相対リンクを維持する。
- `grep` で `compose/`, `configs/`, `examples/`, `Docker/`, `documents/design/`（`archive/` 除く）, `documents/guides/` に旧 `consul-agent-` が残っていないことを確認する。

## テスト

- `node_modules/.bin/prettier --check`（変更した6件のMarkdownファイルすべて PASS）
- `npm run tasks:fixlinks -- --check`（PASS）
- 旧 `consul-agent-*` / `sincro-consul-agent` の残存参照検査（現行文書・Compose・Dockerfile・テストすべて 0件）
- `docker compose --env-file examples/compose.env -f compose.yml config --quiet`（PASS）
- `node --test scripts/tests/consul-compose.test.mjs scripts/tests/recognizer-layout-compose.test.mjs scripts/tests/llama-compose.test.mjs scripts/tests/nemo-compose.test.mjs scripts/tests/frontend-consul-registration.test.mjs`（15件 PASS）
- `PYTHONPATH=sincromisor-server/japanese-analyzer/src .venv/bin/python -m pytest -q sincromisor-server/japanese-analyzer/tests/test_process_argument.py`（18件 PASS）
- `npm run tasks:check:structure`（failures=0）

## ドキュメント同期の要否

本タスク自体が共有 `consul-agent` 化に伴うドキュメント同期タスクである。
