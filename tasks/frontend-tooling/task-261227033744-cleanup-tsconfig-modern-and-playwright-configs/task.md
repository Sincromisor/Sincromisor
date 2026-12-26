# 空のtsconfig.modern.json廃止とPlaywright設定群を集約する

## 背景 / 目的

移行後の残骸ファイルとリポジトリルート直下のテスト設定散乱を解消し、設定の入口を分かりやすくする（根拠: ユーザー要求および不要な間接参照の蓄積）。

- `sincromisor-frontend/tsconfig.modern.json` は `{ "extends": "./tsconfig.json" }` のみを含む空ラッパーのまま残存しており、[sincromisor-frontend/package.json](../../../sincromisor-frontend/package.json)、[Docker/sincro-frontend/Dockerfile](../../../Docker/sincro-frontend/Dockerfile)、[Docker/sincro-rtc/Dockerfile](../../../Docker/sincro-rtc/Dockerfile)、[documents/rules/coding-ts.md](../../../documents/rules/coding-ts.md) が不要に依存している。
- リポジトリルート直下に Playwright 関連ファイルが 5 本（`playwright.config.ts`、`playwright.browser.ts`、`playwright.css.config.ts`、`playwright.rtc-integration.config.ts`、`playwright.rtc-integration.env.ts`）散らばっており、ルート [tsconfig.json](../../../tsconfig.json) もこれら 5 本のためだけに配置されている。

## 完了条件（受け入れ条件）

- [x] `sincromisor-frontend/tsconfig.modern.json` が削除され、[sincromisor-frontend/package.json](../../../sincromisor-frontend/package.json) の `typecheck`、[Docker/sincro-frontend/Dockerfile](../../../Docker/sincro-frontend/Dockerfile)、[Docker/sincro-rtc/Dockerfile](../../../Docker/sincro-rtc/Dockerfile)、および [documents/rules/coding-ts.md](../../../documents/rules/coding-ts.md) が `tsconfig.json` を直接参照するよう更新されている。
- [x] ルート直下の Playwright 関連ファイルのうち、既定入口となる `playwright.config.ts` 以外の補助モジュールと専用設定（`playwright.browser.ts`、`playwright.css.config.ts`、`playwright.rtc-integration.config.ts`、`playwright.rtc-integration.env.ts`）が専用ディレクトリ（例: `configs/playwright/` または `sincromisor-frontend/tests/config/` 等）へ集約され、ルート直下の散乱が解消されている。
- [x] ルート [tsconfig.json](../../../tsconfig.json)、[package.json](../../../package.json)（`browser:test:css` 等）、[browser_test.go](../../../sincromisor-server/sincro-rtc/internal/rtcintegration/browser/browser_test.go)、[documents/rules/playwright-cli.md](../../../documents/rules/playwright-cli.md)、[sincromisor-server/sincro-rtc/internal/rtcintegration/README.md](../../../sincromisor-server/sincro-rtc/internal/rtcintegration/README.md) の参照パスがすべて新配置へ同期されている。
- [x] `npm run typecheck`、`npm run build`、各 Playwright 設定の `--list` 確認、および `sincro-rtc` の該当 Go コンパイル確認が成功する。

## 設計判断

- `playwright.config.ts` は `playwright test`（`npm run browser:test`）および一部ツールの既定検出対象であるためリポジトリルートに残し、残りの 4 本（共通設定ヘルパー・CSS テスト設定・RTC 結合テスト設定と環境定義）を 1 ディレクトリへまとめる。
- 集約先ディレクトリは、リポジトリ内の既存規約（`configs/` にサーバー系設定ファイルが集約されている点、またはテスト資産の配置）を踏まえて実装時に `configs/playwright/` など責務の明確な 1 箇所を選ぶ。
- `sincromisor-frontend/tsconfig.modern.json` は旧 legacy/modern 分離時代の遺物であり、現在は `tsconfig.json` と完全同一のため廃止して直接 `tsconfig.json` を使う。

## スコープ境界

- **対象**:
    - `sincromisor-frontend/tsconfig.modern.json`（削除）、`sincromisor-frontend/package.json`、`Docker/sincro-frontend/Dockerfile`、`Docker/sincro-rtc/Dockerfile`
    - `playwright.browser.ts`、`playwright.config.ts`、`playwright.css.config.ts`、`playwright.rtc-integration.config.ts`、`playwright.rtc-integration.env.ts`、ルート `tsconfig.json`、`package.json`
    - `sincromisor-server/sincro-rtc/internal/rtcintegration/browser/browser_test.go`
    - 関連ドキュメント（`documents/rules/coding-ts.md`、`documents/rules/playwright-cli.md`、`sincromisor-server/sincro-rtc/internal/rtcintegration/README.md`）
- **非対象**:
    - `sincromisor-frontend/tests/` 配下のテストケース本体の書き換え
    - `documents/design/archive/legacy-flat/` 配下の過去記録の改変

## 実装方針

- `tsconfig.modern.json` の参照元を `git grep` で再確認し、`sincromisor-frontend/package.json` と Dockerfile 2 本、現行ルール文書を `tsconfig.json` へ切り替えてから `tsconfig.modern.json` を削除する。
- Playwright 補助・専用設定 4 本を移動し、`testDir` や `outputDir`、`globalSetup` の相対パスが設定ファイル基準で正しく解決されるよう調整する（Playwright の相対パス解決基準に注意する）。
- ルート `tsconfig.json` の `include` と Go 側 `browser_test.go` の `--config` パスを更新し、TypeScript の型検査（`npx tsc -p tsconfig.json`）も通ることを確認する。

## テスト

リポジトリルートで次を実行する。

```sh
npm run typecheck
npx tsc -p tsconfig.json
npm run build
npm run browser:test -- --list
npm run browser:test:css -- --list
(cd sincromisor-server/sincro-rtc && go test -c ./internal/rtcintegration/browser)
npm run tasks:fixlinks -- --check
```

- RTC 結合テスト設定も移動後のパスを指定して `npm run browser:test -- --config <新パス> --list` でテスト一覧が解決できることを確認する（生成した Go テストバイナリは確認後に削除する）。

## ドキュメント同期の要否

- 要: [documents/rules/coding-ts.md](../../../documents/rules/coding-ts.md)（`tsconfig.modern.json` の記述を `tsconfig.json` へ更新）、[documents/rules/playwright-cli.md](../../../documents/rules/playwright-cli.md) および [sincromisor-server/sincro-rtc/internal/rtcintegration/README.md](../../../sincromisor-server/sincro-rtc/internal/rtcintegration/README.md)（Playwright 設定パスの更新）。

## 実装・確認結果

- フロントエンドの型検査を `tsconfig.json` に統一し、Dockerfile 2本から旧設定のコピーを削除した。旧設定ファイルを削除し、現行の規約も同期した。
- Playwrightの補助モジュールと専用設定4本を [configs/playwright/](../../../configs/playwright/) へ集約した。既定設定はルートに置き、専用設定のテスト・出力先・初期化処理の参照とCSS試験用サーバーの作業ディレクトリを調整した。
- npmスクリプト、ルートの型検査設定、Goの起動引数、関連文書を新配置へ同期した。過去タスクの旧設定へのリンクは当時の記録表記または現行ファイルへのリンクに修正した。

| 確認                                                                                   | 結果                                     |
| -------------------------------------------------------------------------------------- | ---------------------------------------- |
| `npm run typecheck`                                                                    | 成功                                     |
| `npx tsc -p tsconfig.json`                                                             | 成功                                     |
| `npm run build`                                                                        | 成功                                     |
| `npm run browser:test -- --list`                                                       | 成功（50件）                             |
| `npm run browser:test:css -- --list`                                                   | 成功（12件）                             |
| `npm run browser:test -- --config configs/playwright/rtc-integration.config.ts --list` | 成功（1件）                              |
| `go test -c ./internal/rtcintegration/browser`                                         | ビルドタグが必要なため失敗               |
| `go test -tags=rtcintegration -c ./internal/rtcintegration/browser`                    | 成功。生成した `browser.test` は削除済み |
| `npm run infra:test`                                                                   | 成功（19件）                             |
| `npm run tasks:fixlinks -- --check`                                                    | 成功                                     |
| `npm run check:md`                                                                     | 成功                                     |
| `npm run tasks:check:structure`                                                        | 成功                                     |
| `npm run check:biome --workspace sincromisor-frontend`                                 | 成功                                     |
| `npm run tasks:check:frontend-structure`                                               | 成功                                     |

Goのコンパイル確認は `sincromisor-server/sincro-rtc` で実行した。対象ファイルに既存の `//go:build rtcintegration` があるため、タグ付きのコマンドで実際の対象を確認した。Goキャッシュへの書き込み制限と子プロセス実行制限で失敗した検査は、制限を解消して再実行した。ブラウザーの実行試験は一覧取得までとした。コメント点検も完了した。
