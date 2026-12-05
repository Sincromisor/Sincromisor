# コンテナイメージ管理の標準化とダイジェスト固定の撤廃

## 背景 / 目的

1. Compose の自作イメージは `${SINCRO_REGISTRY_NAME}/<service>:<tag>` で統一されている一方、開発・検証用の一時イメージに名前空間やラベルの規約がなく、多様なリポジトリ名のイメージが乱立して現役・不要の判別が困難になり、ディスク容量を圧迫しやすい。また、公開スクリプトが生成する履歴タグや未参照イメージを安全に棚卸し・整理する手段がない。
2. 外部・基底イメージの多くが `@sha256:` のダイジェストで固定され、さらに `examples/compose.env` へ `SINCRO_LLAMA_IMAGE` のダイジェスト既定値が埋め込まれているため、既存 `.env` へセキュリティ更新が反映されず、OS 基底イメージ（`ubuntu:24.04` 等）もビルド時のセキュリティパッチを取り込めない。`compose/speech-recognizer-gemma.yml` の `llama-transcriber` はダイジェスト直書きで変数指定とも乖離している。

本タスクは、ユーザー要求に基づきダイジェスト固定要件を撤廃してバージョン／チャネルタグ基準へ統一し、一時イメージの命名・ラベル規約と棚卸し・安全削除スクリプトを整備する。

## 完了条件（受け入れ条件）

- [x] `documents/rules/docker-compose.md` を改定し、ダイジェスト固定（`@sha256:`）の原則禁止とタグ指定基準（OS・CUDA・チャネル型 vs アプリ・ミドルウェアのバージョンタグ）、一時イメージの単一名前空間（`local.sincromisor.test/<service>:<task-id>`）と必須ラベル、棚卸し・BuildKit キャッシュ上限運用を明文化する。
- [x] `Docker/**/Dockerfile`（9ファイル）、`compose/llama-server.yml`、`compose/speech-recognizer-gemma.yml`、`examples/compose.env` から既存の `@sha256:` 固定を撤廃する。`llama-server` と `llama-transcriber` の既定イメージを `ghcr.io/ggml-org/llama.cpp:server-cuda13` に統一し、`examples/compose.env` の `SINCRO_LLAMA_IMAGE` は空欄の任意上書き項目とする。
- [x] `compose/log-collector.yml` の `vector`・`log-observer` に `pull_policy: build` を補完する。
- [x] ローカルイメージを現行 Compose 定義と稼働・停止コンテナから `active` / `ephemeral` / `stale` / `unrelated` の 4 区分へ分類し、ドライラン既定かつ `--force` なしで安全に区分削除できる `scripts/docker-images-audit.mjs` と単体テストを追加する。
- [x] `scripts/publish-images.mjs` に公開完了後のローカル履歴タグ整理機能（`--prune-local`）を追加し、既存テストを含めて確認する。
- [x] 外部・基底イメージのバージョンタグ更新をダイジェスト固定なしで検知できる `renovate.json`（`pinDigests: false`）を追加する。
- [x] 関連するテスト（`scripts/tests/llama-compose.test.mjs`、`scripts/tests/publish-images.test.mjs`、新規テスト）および Compose 構成検査、設計文書・Markdown 整形確認が通る。

## 設計判断

- **ダイジェスト固定の廃止**: `@sha256:` による固定は更新負荷とセキュリティ更新取りこぼしを招くため原則禁止とする（互換障害の緊急回避で一時的に使う場合のみ理由・期限・解除条件を明記）。OS・CUDA・チャネル型イメージは系列／チャネルタグ（例: `ubuntu:24.04`, `ghcr.io/ggml-org/llama.cpp:server-cuda13`）、アプリ・ミドルウェア外部イメージはバージョンタグ（例: `hashicorp/consul:2.1.0`）を指定し、タグ省略と `latest` は引き続き禁止する。
- **`SINCRO_LLAMA_IMAGE` の正本分離**: 既定値の正本は `compose/llama-server.yml` と `compose/speech-recognizer-gemma.yml` の `${SINCRO_LLAMA_IMAGE:-ghcr.io/ggml-org/llama.cpp:server-cuda13}` とする。`examples/compose.env` では空欄とし、既存 `.env` に古いダイジェスト値が残っている環境では空欄化（または行削除）で追随できるよう設計文書へ移行案内を記載する。
- **一時イメージの名前空間とラベル**: 通常検証は `docker compose build <service>` を原則とし、別名ビルドが必要な場合のみ `local.sincromisor.test/<service>:<task-id>` かつ `--label dev.sincromisor.ephemeral=true --label dev.sincromisor.task=<task-id>` を付与する。
- **棚卸しスクリプトの安全性**: 現役判定には `examples/compose.env` を用いた全認識器レイアウトおよび任意構成に加え、存在する場合は現行 `.env` の展開結果と `docker ps -a` の実コンテナ参照 ID をすべて含める。`active` イメージ ID を共有する参照は削除対象外とし、`unrelated`（他プロジェクト）は一切削除しない。`clean` は `--apply` 指定時のみ実行する。

## スコープ境界

- 対象:
    - `documents/rules/docker-compose.md`、`documents/design/infrastructure/compose.md`、`documents/design/infrastructure/logging.md`、`documents/design/infrastructure/image-publishing.md`、`documents/design/backend/services/speech-recognizer.md`
    - `Docker/**/Dockerfile`（`@sha256:` 除去対象の 9 ファイル）
    - `compose/llama-server.yml`、`compose/speech-recognizer-gemma.yml`、`compose/log-collector.yml`、`examples/compose.env`
    - `scripts/docker-images-audit.mjs`、`scripts/tests/docker-images-audit.test.mjs`、`scripts/publish-images.mjs`、`scripts/tests/publish-images.test.mjs`、`scripts/tests/llama-compose.test.mjs`、`package.json`、`renovate.json`
- 非対象:
    - 既存の `.env` の自動書き換え
    - 実イメージの本番ビルド・GHCR 公開・稼働中コンテナの再作成
    - 開発用ホストの実運用記録の公開リポジトリへの記載（ローカル棚卸しはリポジトリ外の運用作業として実施する）

## 実装方針

1. `Docker/**/Dockerfile`・`compose/*.yml`・`examples/compose.env` の `@sha256:` 固定を撤廃し、`llama-server` / `llama-transcriber` の参照と `pull_policy: build` を整える。
2. `documents/rules/docker-compose.md` と関連設計文書を同期する。
3. `scripts/docker-images-audit.mjs` を新設し、Compose 定義と Docker CLI の出力を分離して単体テスト可能に実装する（`package.json` に `images:audit` スクリプトを追加）。
4. `scripts/publish-images.mjs` に全件公開確認後の `--prune-local` オプションを追加する。
5. `renovate.json` を追加し、`pinDigests: false` で Dockerfile / Docker Compose のバージョンタグ更新を検知可能にする。
6. `scripts/tests/llama-compose.test.mjs` を新契約へ更新し、全関連テスト・Compose 構成検査・Markdown 検査を実行する。

## テスト

- `node --test scripts/tests/llama-compose.test.mjs scripts/tests/publish-images.test.mjs scripts/tests/docker-images-audit.test.mjs scripts/tests/recognizer-layout-compose.test.mjs`
- `docker compose --env-file examples/compose.env -f compose.yml config --quiet`（および `gemma-chat` 等の認識器レイアウト構成検査）
- `node_modules/.bin/prettier --check <変更したMarkdownファイル...>`
- `npm run tasks:done -- tasks/infrastructure/task-261206001516-container-image-governance`

## ドキュメント同期の要否

要。既存契約（ダイジェスト固定要件、`SINCRO_LLAMA_IMAGE` の既定値供給元、一時イメージ規約、公開後ローカル履歴整理）を変更するため、`documents/rules/docker-compose.md`、`documents/design/infrastructure/compose.md`、`documents/design/infrastructure/logging.md`、`documents/design/infrastructure/image-publishing.md`、`documents/design/backend/services/speech-recognizer.md` を同期した。

## 実装・確認結果

- Dockerfile 9ファイル、`compose/llama-server.yml`、`compose/speech-recognizer-gemma.yml`、`examples/compose.env` から `@sha256:` 固定を撤廃し、`llama-server` と `llama-transcriber` の既定イメージを `ghcr.io/ggml-org/llama.cpp:server-cuda13` に統一した。`compose/log-collector.yml` の `vector`・`log-observer` に `pull_policy: build` を補完した。
- `scripts/docker-images-audit.mjs`（`npm run images:audit`）と単体テストを追加し、`scripts/publish-images.mjs` に `--prune-local` オプションを追加した。外部イメージのバージョンタグ更新検知用に `renovate.json`（`pinDigests: false`）を追加した。
- `node --test scripts/tests/llama-compose.test.mjs scripts/tests/publish-images.test.mjs scripts/tests/docker-images-audit.test.mjs scripts/tests/recognizer-layout-compose.test.mjs`: 22件すべて PASS。
- `docker compose --env-file examples/compose.env -f compose.yml config --quiet`（既定構成および `SINCRO_RECOGNIZER_LAYOUT=gemma-chat`）: PASS。
- `grep -rn "@sha256:" Docker/ compose/ examples/`: 残存なし。
- 変更 Markdown 6ファイルの Prettier 検査・リンク検査・コメント点検: PASS。
- 未実行: 実イメージの本番ビルド・GHCR 公開・稼働中コンテナの再作成（本タスクの非対象）。
