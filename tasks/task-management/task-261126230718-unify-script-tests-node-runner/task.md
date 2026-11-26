# タスク管理スクリプトの単体テストをNode標準ランナーへ統一する

## 背景と目的

本プロジェクトは `package.json` の `engines` で Node.js と npm を標準の実行環境としているが、`scripts/*/__tests__/` 配下の単体テスト14本のうち11本が `bun:test`（および一部で `import.meta.dir`）に依存しており、`node --test` で一括実行すると `ERR_UNSUPPORTED_ESM_URL_SCHEME` で失敗する。また、`package.json` にスクリプト群の単体テストを一括実行するコマンドが定義されていない。

[タスク管理の確認コマンド](../../README.md#確認コマンド) に定める「タスク管理のみの変更ではタスク管理ツールの検査を実行する」を標準の Node.js 環境だけで1コマンド実行できるよう、単体テストを `node:test` と `node:assert/strict` に統一する。

## 完了条件

- [x] `scripts/tasks/__tests__/`、`scripts/git/__tests__/`、`scripts/gen/__tests__/`、`scripts/gate/__tests__/` にある `bun:test` 依存の11ファイルをすべて `node:test` と `node:assert/strict` に移行し、Bun 固有の `import.meta.dir` などの API 依存を解消する。
- [x] `package.json` に `scripts/*/__tests__/*.test.mjs` を一括実行するスクリプト（`tasks:test`）を追加し、標準の Node.js 環境で全14ファイルのテストが成功する。
- [x] [タスク管理文書](../../README.md#スクリプト) と [独自変更記録](../../../.agents/CUSTOMIZATIONS.md) に `npm run tasks:test` を反映する。

## 変更範囲

- 対象:
    - `scripts/gate/__tests__/atomicWrite.test.mjs`
    - `scripts/gate/__tests__/untrackedContentHash.test.mjs`
    - `scripts/gen/__tests__/genCodex.test.mjs`
    - `scripts/git/__tests__/checkCommitMessage.test.mjs`
    - `scripts/tasks/__tests__/closeCommitBody.test.mjs`
    - `scripts/tasks/__tests__/closeCommitPaths.test.mjs`
    - `scripts/tasks/__tests__/genIndexIdempotency.test.mjs`
    - `scripts/tasks/__tests__/metaCustomFields.test.mjs`
    - `scripts/tasks/__tests__/nextTasks.test.mjs`
    - `scripts/tasks/__tests__/setMetaCustomFields.test.mjs`
    - `scripts/tasks/__tests__/taskLanguage.test.mjs`
    - `package.json`、`tasks/README.md`、`.agents/CUSTOMIZATIONS.md`
- 非対象: タスク管理スクリプト本体の仕様変更、`gateSteps`（フロントエンド全体検査）への組み込み。

## 実装方針

- 既に `node:test` で実装されている `scripts/tasks/__tests__/optionalTaskArtifacts.test.mjs` および `scripts/eval/__tests__/` の記述形式にそろえる。
- 各テストが検証している既存の条件・境界ケースを削らずにアサーションのみを置き換える。

## 確認方法

- `npm run tasks:test` を実行し、全テストが Node.js で成功することを確認する。
- `npm run tasks:check`、`npm run tasks:index`、`npm run tasks:index:check`、および変更した Markdown・JSON・スクリプトの整形確認を実行する。

## 確認結果

- `npm run tasks:test` を実行し、全14ファイル（86テスト）が Node.js 標準テストランナーで成功することを確認した。
- `rg -n "bun:|Bun\.|import\.meta\.dir" scripts/` で Bun 固有 API への依存が残っていないことを確認した。
- `package.json` の Biome 検査、変更した Markdown の Prettier 整形・確認、`npm run tasks:index`、`npm run tasks:index:check`、`npm run tasks:check` がすべて通過した。
