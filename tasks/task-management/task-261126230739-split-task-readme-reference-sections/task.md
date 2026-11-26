# タスク管理READMEの詳細規定を分割し参照負荷を下げる

## 背景と目的

`tasks/README.md` は現在367行（約39 KB）に達しており、[Markdown規約](../../../documents/rules/coding-md.md#3-文書構成) が目安とする120〜200行（300行超で分割検討）を大きく超えている。通常の局所変更であっても、エージェントが `tasks/README.md` を参照するたびに旧形式移行の互換仕様、公開範囲の詳細な判断基準、破壊的変更を含むコミット文面の全パターン例まで読み込むことになり、コンテキスト消費と規則改訂時の確認負荷を高めている。

通常作業の入口となる `tasks/README.md` を簡潔な基本運用手順に絞り、特定条件でのみ必要になる詳細規定を別文書へ分離する。

## 完了条件

- [x] `tasks/README.md` を300行未満（目安200行前後）へ整理し、基本方針・標準レイアウト・ファイルの役割・状態・主要スクリプト・作業経路・通常の確認コマンドが短時間で把握できる構成にする。
- [x] 特定条件で参照する詳細規定（公開成果物と非公開検証原本の詳細規定、調査・比較・評価タスクの完了判断の詳細、旧形式ID・移行互換の履歴仕様など）を `tasks/` 配下の適切な参照文書へ分割し、`tasks/README.md` からは要約とリンクで案内する。
- [x] リポジトリ内のすべての参照元（`AGENTS.md`、`tasks/AUTHORING-CHECKLIST.md`、`documents/rules/coding-md.md`、`.claude/commands/*.md`、`.claude/agents/*.md`、`.agents/CUSTOMIZATIONS.md`）の相対リンクと見出しアンカーを同期し、`npm run gen:codex` で生成スキル・エージェントを更新する。
- [x] `npm run tasks:fixlinks` で壊れた相対リンクがないこと、および既存の完了タスクからの参照が壊れないことを確認する。

## 変更範囲

- 対象: `tasks/README.md`、新設する `tasks/` 配下の参照 Markdown 文書、`AGENTS.md`、`tasks/AUTHORING-CHECKLIST.md`、`documents/rules/coding-md.md`、`.claude/commands/*.md`、`.claude/agents/*.md`、`.agents/CUSTOMIZATIONS.md`、および `npm run gen:codex` の生成物。
- 非対象: タスク管理ルール自体の緩和・変更（特に公開範囲、コメント品質、評価タスクの完了条件の必須要件は一切削らない）、完了済みタスク本文の一括書き換え。

## 設計判断

- 既存の完了済みタスク本文（`tasks/**/task.md`）には `../../README.md#公開成果物と非公開検証原本` などのアンカー付きリンクが残っているため、`tasks/README.md` 側にも同名の短い節見出し（分割先文書への案内リンクを含む）を残すことで、過去タスクを書き換えずにアンカー互換性を保つ。

## 確認方法

- `npm run gen:codex`、`npm run gen:codex:check`、`npm run tasks:fixlinks`、`npm run tasks:check`、`npm run tasks:index`、`npm run tasks:index:check` を実行する。
- 変更・追加したすべての Markdown ファイルに対して Prettier の `--check` を実行する。

## 確認結果

- `tasks/README.md` を166行へ整理し、詳細規定を `tasks/publication-boundary.md`、`tasks/commit-convention.md`、`tasks/workflow-reference.md` へ分割したうえで、既存タスク向けの全12見出しアンカーを `tasks/README.md` 側にも保持した。
- `AGENTS.md`、`tasks/AUTHORING-CHECKLIST.md`、`documents/rules/coding-md.md`、`.claude/commands/*.md`、`.claude/agents/*.md`、`.agents/CUSTOMIZATIONS.md` の参照リンクを同期し、`npm run gen:codex` と `npm run gen:codex:check` で生成物の一致を確認した。
- `TASKS_DOCS_DIRS=tasks,documents,.agents,.claude npm run tasks:fixlinks` で壊れリンク0件を確認し、`npm run tasks:done` および変更・追加した全 Markdown ファイルの Prettier `--check` がすべて通過した。
