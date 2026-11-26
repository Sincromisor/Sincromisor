# タスク依存関係の循環参照と無効な依存先を検査する

## 背景と目的

現在の `scripts/tasks/checkTasks.mjs` は、`depends_on` と `superseded_by` に指定されたタスクIDが存在するかのみを検査している。そのため、自己依存や循環依存（タスクAとタスクBが互いに依存する状態）が発生しても `tasks:check` を通過し、`tasks:next` 上で双方が永久に `WAITING` となって着手不能になる。また、未完（`open` / `blocked`）のタスクが `cancelled` または `superseded` になったタスクへ依存し続けていても検出されない。

依存関係のデッドロックと放置を機械的に防ぐため、`checkTasks.mjs` にグラフ整合性の検査を追加する。

## 完了条件

- [x] `scripts/tasks/checkTasks.mjs` が `depends_on` の自己参照および循環参照を検出し、循環経路を含めてエラー報告して非ゼロ終了する。
- [x] `scripts/tasks/checkTasks.mjs` が `superseded_by` の自己参照および循環参照を検出して非ゼロ終了する。
- [x] 非終端状態（`open` / `blocked`）のタスクの `depends_on` に `cancelled` または `superseded` 状態のタスクが含まれる場合、依存の見直しを促すエラーとして検出し非ゼロ終了する。
- [x] 既存の全タスクで `npm run tasks:check` が成功することを確認する。
- [x] 自己依存、複数ノードの循環依存、無効化された依存先、および正常な有向非巡回グラフ（DAG）を検証する単体テストを `node:test` で追加する。

## 変更範囲

- 対象: `scripts/tasks/checkTasks.mjs`、`scripts/tasks/__tests__/`、`tasks/README.md`（状態の整合条件の追記が必要な場合）。
- 非対象: `nextTasks.mjs` の推薦順序ロジックの変更、過去の完了済み（`done` / `cancelled` / `superseded`）タスク間の履歴依存の変更。

## 実装方針

- 深さ優先探索で訪問中ノードを追跡し、同一の循環を重複報告しないよう正規化して出力する。
- 終端状態のタスクが過去に参照していた `depends_on` は履歴記録として許容し、現在進行対象である `open` / `blocked` タスクの未解決依存だけを無効依存の検査対象にする。

## 確認方法

- 追加した単体テストを `node --test` で実行する。
- リポジトリルートで `npm run tasks:check`、`npm run tasks:index`、`npm run tasks:index:check`、および変更ファイルの整形確認を実行する。

## 確認結果

- `scripts/tasks/__tests__/checkTaskGraph.test.mjs` を追加し、`npm run tasks:test` で自己依存・複数ノード循環・`superseded_by` 循環・`open` / `blocked` タスクの無効依存先検出・正常 DAG と終端タスク履歴依存の通過を確認した。
- 既存の全744タスクで `npm run tasks:check`、`npm run tasks:index`、`npm run tasks:index:check` が成功し、変更 Markdown の Prettier 整形・確認を通過した。
