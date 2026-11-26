# コミット検査のタスク参照検証と完了コミット雛形を整合させる

## 背景と目的

コミットメッセージと完了処理に関して、現行の規約と実装の間に次の3点のずれがある。

1. `scripts/git/checkCommitMessage.mjs` は `Refs:` フッターの構文だけを検査しており、`commit-msg` フック実行時に存在しない正規タスクID（`task-...`）を誤記しても検出できない。
2. `package.json` の `taskClose.commitTemplate` と `scripts/tasks/lib.mjs` の `buildCloseCommitBody` が、任意成果物化された現在も無条件に `eval.md` と `impl.md` への参照を出力し、さらに `scripts/tasks/closeTask.mjs` が実行していない `npm run tasks:check` を実行済みであるかのように本文へ記載する。
3. [タスク管理文書](../../README.md#スクリプト) の `tasks:new` 実行例に余分な `--` が含まれており、[起票手順](../../../.claude/commands/new-task.md) と一致していない。

これらを整理し、コミット記録の正確性と検査の実効性をそろえる。

## 完了条件

- [x] `.githooks/commit-msg` から呼ばれる `--file` 検査時に、`Refs:` に記載された正規タスクID（`task-...`）が現在の `tasks/` 配下に実在しない場合はエラーとする。旧形式の `TASK-...` 参照、および過去リビジョン指定（`git rev-list` 経由の履歴検査）ではブランチ外の過去参照を壊さないよう互換性を維持する。
- [x] `closeTask.mjs` でコミット前に `checkTasks.mjs` を実行して記載と実態を一致させるか、または実際に存在する成果物（`task.md` と、存在する場合のみの `eval.md` / `impl.md`）に応じて `buildCloseCommitBody` と `package.json` の `taskClose.commitTemplate` が正確な参照先だけを生成するように改める。
- [x] `tasks/README.md` の `tasks:new` コマンド例から余分な `--` を除去し、実際の引数解釈と一致させる。
- [x] `checkCommitMessage.test.mjs` と `closeCommitBody.test.mjs` に上記条件のテストを追加し、`npm run tasks:test` と `npm run commit:check` が成功する。

## 変更範囲

- 対象: `scripts/git/checkCommitMessage.mjs`、`scripts/tasks/lib.mjs`、`scripts/tasks/closeTask.mjs`、`package.json`、`tasks/README.md`、`.agents/CUSTOMIZATIONS.md`、`scripts/git/__tests__/checkCommitMessage.test.mjs`、`scripts/tasks/__tests__/closeCommitBody.test.mjs`。
- 非対象: 過去のコミット履歴の書き換え、通常変更の1コミット運用の変更。

## 設計判断

- `validateCommitMessage(message, options)` の既定動作はファイルシステムに依存しない純粋関数のままとし、`--file` 実行時（または既知タスクID集合を `options` で渡したとき）に実在確認を有効化する。複数のタスクIDがカンマや空白区切り、または複数行の `Refs:` で指定された場合も解釈できるようにする。
- 完了処理コミットでは、`closeTask.mjs` 内で `setMeta.mjs` 実行後に `checkTasks.mjs` を走らせてからコミットすることで、「`npm run tasks:check` で確認し」という本文の事実性を担保しつつ、成果物参照は実在するファイル（既定は `task.md`、`eval.md` / `impl.md` があれば併記）に合わせる。

## 確認方法

- `npm run tasks:test`、`npm run commit:check`、`npm run tasks:close -- <既存または一時タスク> verdict=PASS attempts=1 --dry-run` を実行して出力文面を確認する。
- `npm run tasks:check`、`npm run tasks:index`、`npm run tasks:index:check`、および変更ファイルの整形確認を実行する。

## 確認結果

- `npm run tasks:test`、`npm run commit:check`、`npm run tasks:close -- tasks/task-management/task-261126230738-align-commit-checks-and-close-template verdict=PASS attempts=1 --dry-run` を実行し、`checkTasks.mjs` の実行手順と実在成果物（`task.md`）のみを参照する本文が出力されることを確認した。
- `package.json` の Biome 検査、変更 Markdown の Prettier 整形・確認、`npm run tasks:index`、`npm run tasks:index:check`、`npm run tasks:check` がすべて成功した。
