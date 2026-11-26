# リンク検査に見出しアンカー検証と検査モードを追加し雛形参照を更新する

## 背景と目的

`task-261126230739-split-task-readme-reference-sections` の実装・確認を通じて、次の課題が判明した。

1. `scripts/tasks/fixLinks.mjs`（`npm run tasks:fixlinks`）はリンク先の `.md` ファイルが存在すると `#見出しアンカー` の実在を確認せずに通過させ、同一ファイル内アンカー（`#...`）やフェンスコードブロック除外も扱っていない。また、壊れリンクや未解決リンクがあっても常に終了コード `0` で終了するため、機械的な合否検査（`--check`）に使えず、単体テストも存在しない。
2. `tasks/README.md` から `tasks/publication-boundary.md` を分割した後も、`scripts/tasks/newTask.mjs` の生成雛形コメントと `scripts/tasks/closeTask.mjs` のエラー案内が分割前の `tasks/README.md` を指したままになっている。

文書分割や規約改訂時のアンカー切れを確実に検出できるよう、`fixLinks.mjs` と単体テスト、およびスクリプトの案内先を整える。

## 完了条件

- [x] `scripts/tasks/fixLinks.mjs` がフェンスコードブロック内の疑似リンクを除外したうえで、同一ファイルおよび相対 `.md` リンクの `#見出しアンカー`（GitHub 互換の見出しスラッグ）の実在を検証する。
- [x] `scripts/tasks/fixLinks.mjs` に `--check` モードを追加し、パスずれ・未解決ファイル・存在しない見出しアンカーが1件でもあれば非ゼロ終了する。
- [x] リポジトリ内の `tasks`・`documents`・`.agents`・`.claude` に対して `--check` 実行がエラーゼロで通過することを確認する。
- [x] `scripts/tasks/newTask.mjs` と `scripts/tasks/closeTask.mjs` の公開範囲参照案内を `tasks/publication-boundary.md` へ更新し、[タスク管理文書](../../README.md#スクリプト) に `--check` を反映する。
- [x] `scripts/tasks/__tests__/fixLinks.test.mjs` に見出しアンカー抽出・相対パス修復・欠落アンカー検出・フェンスコード除外の単体テストを追加する。

## 変更範囲

- 対象: `scripts/tasks/fixLinks.mjs`、`scripts/tasks/__tests__/fixLinks.test.mjs`、`scripts/tasks/newTask.mjs`、`scripts/tasks/closeTask.mjs`、`tasks/README.md`。
- 非対象: 外部 URL（`http://` / `https://`）へのネットワーク疎通確認。

## 確認方法

- `npm run tasks:test`、`TASKS_DOCS_DIRS=tasks,documents,.agents,.claude npm run tasks:fixlinks -- --check`、`npm run tasks:done`、および変更 Markdown の Prettier 検査を実行する。

## 確認結果

- `scripts/tasks/__tests__/fixLinks.test.mjs` を追加し、`npm run tasks:test` で見出しアンカー抽出・パス修復・アンカー欠落検出・コードブロック除外を確認した。
- `TASKS_DOCS_DIRS=tasks,documents,.agents,.claude npm run tasks:fixlinks -- --check` を実行し、全対象文書で壊れリンク・未解決アンカーが0件であることを確認した。
- `npm run tasks:done` と変更 Markdown の Prettier `--check` がすべて通過した。
