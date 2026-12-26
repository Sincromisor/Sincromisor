# scripts/testsとDocker補助ツールのテスト入口・配置を整理する

## 背景 / 目的

インフラ・運用補助スクリプトとテストの配置・実行経路が分裂しており、変更時の確認漏れや配置判断の迷いが生じている（根拠: ユーザー要求および再現済みの実行失敗）。

- `scripts/tests/` に 19 本の `*.test.mjs` が置かれているが、`package.json` に実行スクリプトが存在しない（`npm run tasks:test` は `scripts/*/__tests__/*.test.mjs` のみが対象）。さらに、Docker 不要で高速に実行できる単体テスト（`docker-images-audit.test.mjs`、`publish-images.test.mjs`、`frontend-consul-registration.test.mjs`、`runtime-shell-diagnostics.test.mjs`、`s3-registration.test.mjs` 等）と、実 Docker/Compose を起動する結合テスト（`log-collector.test.mjs`、`log-multihost.test.mjs`、`bandog-consul.test.mjs` 等）が同一ディレクトリに混在している。
- `Docker/logging/observer/` には Go ソースとテスト（`main.go`、`delivery.go`、`main_test.go`、`delivery_test.go`）があるにもかかわらず `go.mod` が存在しないため、`cd Docker/logging/observer && go test ./...` が `directory prefix . does not contain main module` で失敗する。
- 補助スクリプトが `scripts/` と `utils/` に二分されており、`utils/` 配下には参照元が見つからない旧スクリプト（`utils/consul/DeregisterInactiveNodes.py`、`utils/setup/frontend.sh`、`utils/setup/server.sh`）と現役ツール（`utils/export_playback_sample.py`、`utils/setup/proper_noun_dictionary.sh`、`utils/setup-devenv/`）が混在している。

## 完了条件（受け入れ条件）

- [x] `Docker/logging/observer/` に `go.mod` が配置され、`cd Docker/logging/observer && go test ./...` がローカル環境で成功し、[Docker/logging/observer/Dockerfile](../../../Docker/logging/observer/Dockerfile) のビルド定義とも整合している。
- [x] `scripts/tests/` 配下のテストについて、Docker 不要の単体テスト群を一括実行できる npm スクリプト（例: `npm run infra:test` または `npm run scripts:test`）が [package.json](../../../package.json) に追加され、Docker 必須の結合テストと区別して実行できる。
- [x] `utils/` 配下の未参照スクリプト（`utils/consul/DeregisterInactiveNodes.py`、`utils/setup/frontend.sh`、`utils/setup/server.sh`）について、現行手順での要否を精査したうえで不要なものを削除し、残すスクリプトの役割・参照先を整理する。
- [x] `scripts/` と `utils/` の役割境界（または集約方針）が関連文書へ反映され、リンク切れがない。

## 設計判断

- `scripts/tests/` のテストファイル自体を移動する場合は、[documents/design/infrastructure/logging.md](../../../documents/design/infrastructure/logging.md) や [documents/design/infrastructure/image-publishing.md](../../../documents/design/infrastructure/image-publishing.md) 等の参照パスも同時に同期する。移動せずに命名規則または実行スクリプトのグルーピングで分離してもよい。
- `Docker/logging/observer/` は外部依存を持たない Go 標準ライブラリ構成のため、独立した `go.mod` を置くことで `sincromisor-server/sincro-rtc/go.mod` と依存を混ぜずに単体テスト可能にする。
- `utils/` 配下で現役の `utils/setup-devenv/`、`utils/setup/proper_noun_dictionary.sh`、`utils/export_playback_sample.py` は複数のガイド・README から直接コマンド例として参照されているため、移動する場合はすべての参照元を漏れなく更新する（無理に移動せず `utils/` の役割を明文化する判断も可）。

## スコープ境界

- **対象**:
    - `Docker/logging/observer/`（`go.mod`、`Dockerfile`）
    - [package.json](../../../package.json)（インフラ・スクリプト向けテスト入口の追加）
    - `scripts/tests/` のテスト分類・補助整理
    - `utils/` 配下の未参照旧スクリプト精査・整理
    - 参照元ドキュメント（[documents/design/infrastructure/logging.md](../../../documents/design/infrastructure/logging.md)、[documents/design/infrastructure/image-publishing.md](../../../documents/design/infrastructure/image-publishing.md) 等）
- **非対象**:
    - Docker 実環境を要する全結合テスト（`log-collector.test.mjs` 等）のロジック改修
    - `utils/setup-devenv/setup.sh` の導入手順そのものの変更

## 実装方針

- `Docker/logging/observer/` に `go.mod` を追加し、`Dockerfile` の `COPY` と `go build` をモジュールビルド（`go build -o /log-observer .`）へ揃える。
- `scripts/tests/*.test.mjs` の各ファイルが `docker` / `docker compose` コマンド実行を必要とするかを棚卸しし、Docker 不要で常に実行できるテスト群を `package.json` の npm スクリプトから一括実行できるようにする。
- `utils/consul/DeregisterInactiveNodes.py`、`utils/setup/frontend.sh`、`utils/setup/server.sh` の履歴・参照元を確認し、廃止済み入口や不要な旧ツールを削除する。

## テスト

リポジトリルートで次を実行する。

```sh
(cd Docker/logging/observer && go test ./...)
npm run tasks:test
npm run tasks:fixlinks -- --check
```

- 新設した `scripts/tests/` 単体テスト用の npm スクリプトを実行し、Docker デーモンに依存せず全件成功することを確認する。
- `Docker/logging/observer/Dockerfile` を変更した場合は構文・ビルド確認（利用可能なら `docker build` または `--check`）を行う。

## ドキュメント同期の要否

- 要: テスト実行入口やスクリプトパスを変更した箇所に対応する [documents/design/infrastructure/logging.md](../../../documents/design/infrastructure/logging.md)、[documents/design/infrastructure/image-publishing.md](../../../documents/design/infrastructure/image-publishing.md)、[tasks/README.md](../../README.md)（確認コマンド表に必要なら追記）を同期する。

## 実装・確認結果

- ログ監視をGo 1.27.5の独立モジュールにし、Dockerfileをモジュール単位のビルドに変更した。標準ライブラリのみを利用するため `go.sum` は不要。
- 既存19ファイルの外部コマンド呼び出しと実行条件を確認した。公開テストの実Compose照合1件を `publish-images-compose.test.mjs` に分離し、20ファイルを次の3つの入口に割り当てた。ファイルの配置は明示リストで管理する。

    | npmスクリプト            | ファイル数 | 実行条件                                             |
    | ------------------------ | ---------: | ---------------------------------------------------- |
    | `infra:test`             |          5 | Docker不要。シェル・外部コマンドの模擬実行と静的検査 |
    | `infra:test:compose`     |          6 | Docker Compose CLIによる構成検査。デーモン不要       |
    | `infra:test:integration` |          9 | Dockerデーモンと実コンテナが必要                     |

- 旧スクリプト3本について `git grep` と `git log --follow` で参照・履歴を確認した。旧フロント入口はnpm workspacesへの集約（`d29f6ac7f`）、旧サーバー入口はCompose前提への移行（`8d6ed40a3`）を経た補助処理で、現行の開発環境導入手順で代替できる。Consulの旧ノード削除ツールは `2b825b1ba` で追加された手動処理で、現行手順からの呼び出しはない。3本を削除し、旧フロント入口を参照する完了タスクのリンクを当時のパスの記録に変更した。
- 現役の個別ツールを保持し、[タスク管理の確認コマンド](../../README.md#インフラ補助スクリプトとテスト)に役割境界と各入口を記載した。
- 単体テストの古いUbuntu 26.04イメージ期待値を現行ログ監視のGoイメージへ更新した。Compose構成検査にも現行仕様のVector Fluent受信ポート（ループバックのみ）を反映した。

### 確認結果

| コマンド                                                                     | 結果                                   |
| ---------------------------------------------------------------------------- | -------------------------------------- |
| `(cd Docker/logging/observer && go test ./...)`                              | PASS                                   |
| 同モジュールの `go vet ./...`、`go mod tidy -diff`、`CGO_ENABLED=0 go build` | PASS                                   |
| `npm run infra:test`                                                         | PASS（18件）                           |
| `npm run infra:test:compose`                                                 | PASS（16件）                           |
| `npm run tasks:test`                                                         | PASS（132件）                          |
| `npm run tasks:fixlinks -- --check`                                          | PASS                                   |
| `npm run check:md`                                                           | PASS                                   |
| `npm run tasks:check:structure`                                              | PASS（失敗0件）                        |
| `docker buildx build --check Docker/logging/observer`                        | Docker APIへの接続権限不足により未検証 |

初回のサンドボックス内ではGoのキャッシュ書き込み・ローカル待受とNodeの子プロセス起動が制限されたため、該当検査は権限付きで再実行した。npmの再実行には指定のNode.js 26.12.1を使用した。実コンテナを起動する結合テストは未実行。変更したMarkdownはPrettierで整形し、コメントを点検した。
