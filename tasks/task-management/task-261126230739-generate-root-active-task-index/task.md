# 全カテゴリを横断する進行中タスク索引を自動生成する

## 背景と目的

現在、`scripts/tasks/genIndex.mjs` は25個の `tasks/<category>/index.md` を個別に生成するが、各ファイルの大部分は完了済みの過去タスクで占められており、リポジトリ全体で現在進行中（`open` / `blocked`）のタスクや全カテゴリの一覧を Markdown 上で俯瞰できる入口がない。

エディタ上や文書閲覧時にプロジェクト全体の残タスクと依存状況を即座に把握できるよう、ルート索引 `tasks/index.md` の自動生成を追加する。

## 完了条件

- [x] `npm run tasks:index` がカテゴリ別 `index.md` に加えて `tasks/index.md` の自動生成ブロックを更新し、`npm run tasks:index:check` が `tasks/index.md` の差分・未更新も検査する。
- [x] `tasks/index.md` には、(1) 全カテゴリ横断の非終端タスク（`open`・`blocked`）の一覧表（カテゴリ・タスクへのリンク・タイトル・依存状況）、および (2) カテゴリ別の件数集計（未完・停止中・完了・合計と各 `<category>/index.md` への相対リンク）を含める。完了済みの個別タスク700件超は `tasks/index.md` へ展開しない。
- [x] `scripts/tasks/reindex.mjs` のステージ対象に `tasks/index.md` を含める。
- [x] 生成される `tasks/index.md` が Prettier の Markdown 整形規則と矛盾せず、再実行しても差分が生じない（冪等である）ことを単体テストで確認する。
- [x] [タスク管理文書](../../README.md#レイアウト) に `tasks/index.md` の役割を追記する。

## 変更範囲

- 対象: `scripts/tasks/genIndex.mjs`、`scripts/tasks/reindex.mjs`、`scripts/tasks/__tests__/genIndexIdempotency.test.mjs`、`tasks/index.md`、`tasks/README.md`。
- 非対象: 各カテゴリの `tasks/<category>/index.md` の手書き前文や既存テーブル構造の破壊的変更。

## 実装方針

- `genIndex.mjs` の既存の幅計算・エスケープ・`AUTOGEN:tasks` マーカー差し替え処理を再利用し、`tasks/index.md` に手書きの短い案内文がある場合もマーカー外を保持できるようにする。

## 確認方法

- `npm run tasks:test`、`npm run tasks:index`、`npm run tasks:index:check`、`npm run tasks:check` を実行する。
- `node_modules/.bin/prettier --check tasks/index.md tasks/README.md` を実行し、生成直後の `tasks/index.md` が整形変更なしで通過することを確認する。

## 確認結果

- `npm run tasks:test` で `tasks/index.md` の冪等性・Prettier 互換性・`--check` による未更新検出を確認した。
- `npm run tasks:index`、`npm run tasks:index:check`、`npm run tasks:check`、`node_modules/.bin/prettier --check tasks/index.md tasks/README.md` がすべて差分ゼロで通過した。
