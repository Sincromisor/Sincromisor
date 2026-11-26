# 通常変更のタスク完了準備を単一コマンドにまとめる

## 背景と目的

通常変更の完了処理では、[実行手順](../../../.claude/commands/run-task.md) に従い `tasks:set` → `tasks:index` → `tasks:index:check`（直後の重複確認）→ `tasks:check` → タスク文書の Prettier 整形を毎回順番に実行してからコミットする必要がある。一方、既存の `npm run tasks:close` は専用ワークツリー経路向け（タスクディレクトリ単体で別コミットを作る仕様）であり、実装差分とタスク記録・索引を1コミットにまとめる通常変更には使えない。

通常変更でのコマンド実行回数と手順漏れを減らすため、コミット前の完了準備を1コマンドで実行するスクリプトを整備する。

## 完了条件

- [x] 指定した `<task-dir>` に対して、(1) `meta.yaml` の `status=done verdict=PASS attempts=<n>`（`attempts` 省略時は `1`）への更新、(2) タスク配下の変更 Markdown の Prettier 整形、(3) `tasks:index` の実行、(4) `tasks:check`（公開範囲検査を含む）と `tasks:index:check` 相当の検証、を一括で行いコミットは行わないコマンド（例: `npm run tasks:done -- <task-dir> [attempts=1]`）を追加する。
- [x] [run-taskの原本](../../../.claude/commands/run-task.md)、[タスク管理文書](../../README.md)、[独自変更記録](../../../.agents/CUSTOMIZATIONS.md) の通常変更完了手順を新コマンド中心の簡潔な記述へ更新し、`npm run gen:codex` で生成物を同期する。
- [x] 単体テストで、最小構成のタスクに対する完了準備の成功と、必須条件・非公開成果物違反時の非ゼロ終了を確認する。

## 変更範囲

- 対象: `scripts/tasks/`（新規スクリプトまたは既存スクリプトのサブモード）、`package.json`、`.claude/commands/run-task.md`、`.agents/skills/run-task/SKILL.md`（生成）、`tasks/README.md`、`.agents/CUSTOMIZATIONS.md`、`scripts/tasks/__tests__/`。
- 非対象: 専用ワークツリー経路で使う `npm run tasks:close` / `npm run tasks:reindex` の廃止やコミット自動化の強制。

## 設計判断

- 通常変更では実装コード・テスト・設計文書・タスク状態・索引を1つのコミットにまとめるため、新コマンドは `git add` や `git commit` を勝手に行わず、ファイル更新と整合検査までを責務とする（ステージ対象の確認とコミット文面の作成は従来どおり担当者が行う）。

## 確認方法

- `npm run tasks:test`、`npm run gen:codex:check`、`npm run tasks:check`、`npm run tasks:index:check` を実行する。
- 変更した Markdown・JSON・スクリプトの整形確認を実行する。

## 確認結果

- `scripts/tasks/doneTask.mjs` と `scripts/tasks/__tests__/doneTask.test.mjs` を追加し、`npm run tasks:test` で正常系と必須ファイル欠落・非公開成果物混入時の拒否を確認した。
- `npm run gen:codex` と `npm run gen:codex:check` で `.agents/skills/run-task/SKILL.md` を同期し、本タスク自身の完了準備も `npm run tasks:done -- tasks/task-management/task-261126230739-streamline-normal-task-completion` で一括実行・検証した。
- `package.json` の Biome 検査と変更 Markdown の Prettier 整形・確認を通過した。
