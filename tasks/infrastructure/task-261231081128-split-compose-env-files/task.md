# Compose環境設定ファイルの分割と項目・コメント整理

## 背景 / 目的

[examples/compose.env](../../../examples/compose.env) は現在 357 行・136 変数まで肥大化しており、内部固定値や配布 Compose 未使用項目、任意機能、複数ホスト分散配置、詳細チューニングが1ファイルに混在している。
運用時は `git pull` 後にテンプレートと実運用ファイルの `diff` を確認して追加・削除に追従する運用をとっており、かつ複数ホスト分散構成も日常的に利用しているため、次の3点を満たす構成へ再編する。

1. テンプレートと実運用ファイルを機能・変更単位で 1対1 にファイル分割し、`diff` で追加・削除を低負荷に追跡できるようにする。
2. ユーザーが設定する項目とほとんど設定しない項目を棚卸しし、内部固定・未使用項目はテンプレートから除外して Compose 側の既定値へ吸収する。
3. テンプレートを `sshd_config` 方式のコメントアウト既定値（`# KEY=default`）とユーザー視点のわかりやすいコメントへ整理する。

## 完了条件（受け入れ条件）

- [x] `compose.yml` の全 `include` が YAML アンカー経由で `${SINCRO_ENV_DIR:-env}/` 配下の6ファイル（`chat.env`、`speech.env`、`auth-logging.env`、`secrets.env`、`distributed.env`、`advanced.env`）を読み込み、ルート `.env` は Compose 制御・ホスト基本項目を保持したまま全サービスへ継承・上書きできること。
- [x] `compose/distributed.yml` が `include:` 経由で `compose/distributed-ports.yml` と `distributed.env`（および `advanced.env`）を読み込み、`SINCRO_CONSUL_PUBLISH_HOST` を含む分散設定を `env/distributed.env` へ集約しても `-f compose.yml -f compose/distributed.yml` および `COMPOSE_FILE=compose.yml:compose/distributed.yml` で正しく展開されること。
- [x] `compose.yml` および全 `compose/*.yml` の未設定参照（`${VAR}`）へ妥当な既定値（`${VAR:-default}` または空欄検証を維持すべき `${VAR-default}`）を補完し、既定値項目をコメントアウト（`# KEY=default`）したテンプレートでも `SINCRO_ENV_DIR=examples/env docker compose --env-file examples/compose.env -f compose.yml config --quiet` および全対象プロファイルの構成検査が成功すること。
- [x] [examples/compose.env](../../../examples/compose.env) と `examples/env/{chat,speech,auth-logging,secrets,distributed,advanced}.env` が 1変数 = 1ファイル（重複なし）で整備され、配布 Compose 未使用の6項目と内部固定項目がテンプレートから除外され、ユーザー視点のコメントと `sshd_config` 方式のコメントアウト既定値（`COMPOSE_PROFILES`・`COMPOSE_FILE` の最小有効行を除く）へ整理されていること。
- [x] `.gitignore`・`.dockerignore` に `env/` を追加し、`package.json`・`scripts/eval/setupWorktree.mjs`・`scripts/docker-images-audit.mjs`・`scripts/image-publish-targets.mjs`・`utils/setup-devenv/setup.sh`・`scripts/tests/*compose*.test.mjs` が新構成に対応し、`npm run infra:test:compose`、`npm run infra:test`、`npm run tasks:test` が通過すること。
- [x] `README.md`、`AGENTS.md`、関連ルール・設計文書・利用ガイドを新ファイル構成と運用手順（`cp -rn examples/env ./env`、`diff -ru examples/env env`、段階移行）へ同期し、Markdown 整形とリンク検査が通過すること。

## 設計判断

- **1対1 の実行時分割ファイル方式**: `examples/compose.env` ⇔ `.env` および `examples/env/*.env` ⇔ `env/*.env` を 1対1 対応とし、`compose.yml` の `include[].env_file` に `${SINCRO_ENV_DIR:-env}/` 配下の6ファイルを指定する。ルート `.env`（または `--env-file`）は `include.env_file` に列挙せずとも自動的に継承され `env/*.env` より優先されるため、既存の単一 `.env` を持つ環境でも `cp -rn examples/env ./env` だけで設定を壊さずに段階移行できる。
- **ファイル分割の責務境界**:
    - `.env`（`examples/compose.env`）: ルート `compose.yml` 自身で補間する項目（`COMPOSE_PROFILES`、`COMPOSE_FILE`、`SINCRO_RECOGNIZER_LAYOUT`、`SINCRO_COMPOSE_NETWORK_SUBNET`、`SINCRO_ENV_DIR`）と別端末接続の入口（`SINCRO_PION_PUBLIC_IPV4`、`SINCRO_PION_MEDIA_UDP_PORT`）。
    - `env/chat.env`: 会話バックエンド、LLM モデル、既定話者、割り込み・投機的生成、外部・記憶統合 LLM、作業エージェント接続。
    - `env/speech.env`: GPU 音声認識の精度・暫定モード・退避、固有名詞辞書（音声認識＋日本語解析を統合）、リアルタイム音声翻訳。
    - `env/auth-logging.env`: Passkey 認証とログ保持・対話/合成ログ記録設定。
    - `env/secrets.env`: 複数ホスト間で揃える共有シークレット（`SINCRO_AGENT_ADMIN_TOKEN`、`SINCRO_S3_ACCESS_KEY`、`SINCRO_S3_SECRET_KEY`）と外部 API キー。
    - `env/distributed.env`: ホスト固有アドレス（管理 IP・広告先・ログホスト・各サービスの `PUBLIC_BIND_HOST/PORT`）と Consul 参加先をセクション分けして集約。
    - `env/advanced.env`: ほとんどのユーザーが変更しない詳細チューニングとポート・レジストリ衝突回避。
- **`compose/distributed.yml` の `include` ラッパー化**: 既存の `COMPOSE_FILE=compose.yml:compose/distributed.yml` による選択方式を維持しつつ、`compose/distributed.yml` が `compose/distributed-ports.yml` と `${SINCRO_ENV_DIR:-env}/{distributed,advanced}.env` を `include` することで、`SINCRO_CONSUL_PUBLISH_HOST` を `env/distributed.env` へ完全集約する。
- **既定値の正本とコメントアウト記法**: 既定値の正本は `compose.yml` / `compose/*.yml` に置き、テンプレートでは既定値の項目を `# KEY=default` で明示する。空欄を意図的にエラーとする検証契約がある変数には `${VAR-default}` を維持し、Compose 構文上空欄不可または自動生成フォールバックの変数には `${VAR:-default}` を用いる。

## スコープ境界

- **対象**:
    - `compose.yml`、`compose/*.yml`、`compose/distributed-ports.yml`（新設）
    - `examples/compose.env`、`examples/env/*.env`（新設）
    - `.gitignore`、`.dockerignore`、`package.json`、`utils/setup-devenv/setup.sh`
    - `scripts/docker-images-audit.mjs`、`scripts/image-publish-targets.mjs`、`scripts/eval/setupWorktree.mjs`、`scripts/tests/*.test.mjs`
    - `README.md`、`AGENTS.md`、関連する `documents/design/`・`documents/guides/`・`documents/rules/`・`documents/migration/`・`utils/setup-devenv/README.md`
- **非対象**:
    - 既存ローカル `.env` の自動書き換え（ユーザーの手元設定を上書きしない）
    - 環境変数名やコンテナ内アプリケーション設定クラス自体の破壊的変更
    - 実コンテナの起動・ビルド・再作成（静的構成検査と単体・Compose テストで検証する）

## 実装方針

1. `compose.yml` と `compose/*.yml` の既定値未設定43変数へ妥当な既定値を付与し、`compose.yml` に `x-env-files` と `include[].env_file` を配線する。`compose/distributed.yml` を `include` ラッパー化し、本体を `compose/distributed-ports.yml` へ分離する。
2. `examples/compose.env` をスリム化し、`examples/env/{chat,speech,auth-logging,secrets,distributed,advanced}.env` を新設する。配布 Compose 未使用6項目と内部固定項目を除外し、ユーザー視点のコメントと `# KEY=default` 形式へ統一する。
3. `.gitignore`・`.dockerignore`・`package.json`・運用スクリプト・`scripts/tests/` を `SINCRO_ENV_DIR=examples/env` および `env/` コピーへ対応させ、分割ファイルからの変数反映・`distributed.yml` での `env/distributed.env` 参照・コメントアウト既定値の展開を検証するテストを追加する。
4. `README.md`、`AGENTS.md`、設計・ルール・利用ガイドを同期し、Markdown 整形・リンク検査を実行する。

## テスト

- `SINCRO_ENV_DIR=examples/env docker compose --env-file examples/compose.env -f compose.yml config --quiet`
- `SINCRO_ENV_DIR=examples/env docker compose --env-file examples/compose.env -f compose.yml config --services`
- `npm run infra:test:compose`
- `npm run infra:test`
- `npm run tasks:test`
- `npm run check:md`
- `npm run tasks:fixlinks -- --check`

## 確認結果

- `SINCRO_ENV_DIR=examples/env docker compose --env-file examples/compose.env -f compose.yml config --quiet` / `--services`: PASS（標準構成 30 サービス解決）
- `SINCRO_ENV_DIR=examples/env SINCRO_CONSUL_PUBLISH_HOST=192.0.2.10 docker compose --env-file examples/compose.env -f compose.yml -f compose/distributed.yml config --quiet`: PASS
- `npm run infra:test:compose`: 21/21 PASS（新設 `scripts/tests/env-split-compose.test.mjs` の 3 テスト含む）
- `npm run infra:test`: PASS
- `npm run tasks:test`: 132/132 PASS
- `bash -n utils/setup-devenv/setup.sh && shellcheck utils/setup-devenv/setup.sh && bash utils/setup-devenv/test.sh`: PASS
- `npm run tasks:check:structure`: PASS
- `npm run check:md` / `npm run tasks:fixlinks -- --check`: PASS
- コメント点検: PASS（変更したスクリプト・Compose・テンプレートのコメントを確認済み）
- 未実行事項: 実コンテナの起動・ビルドを伴う `npm run infra:test:integration`（本タスクは Compose 構成・テンプレート・文書変更のため静的構成検査と単体テストで確認）

## ドキュメント同期の要否

要。設定ファイルの配置・初期セットアップ手順・`diff` による運用手順・新規環境変数追加時の同期先が変わるため、`README.md`、`AGENTS.md`、`documents/design/infrastructure/{compose,consul,storage,image-publishing,logging}.md`、`documents/design/architecture/passkey-auth-and-roles.md`、`documents/design/backend/services/{agent-server,family-memory-and-chat-backends,speech-translator,text-processor}.md`、`documents/guides/{network-deployment,passkey-auth,proper-noun-dictionary,realtime-translate,logging,mastra-studio}.md`、`documents/rules/{docker-compose,coding-go,coding-cpp,coding-py,coding-ts}.md`、`documents/migration/{multimodal-asr/README,pion/rollout-and-operations}.md`、`utils/setup-devenv/README.md` を同期する。
