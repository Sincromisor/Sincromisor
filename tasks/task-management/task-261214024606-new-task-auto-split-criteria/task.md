# new-taskの既定動作にタスク分割判断と過分割の歯止めを組み込む

## 目的

`new-task` スキルで明示的な分割指示がない場合にも、独立した責務や異なる検証段階が混ざる大きな依頼を自動的に複数タスクへ分割できるようにする。同時に、1ファイル単位の細切れ化を防ぐ基準も明文化する。

### 解決する問題

- [.claude/commands/new-task.md](../../../.claude/commands/new-task.md) が単数タスク前提で書かれており、`--depends` を使った複数起票が既定の選択肢として示されていない。
- [AUTHORING-CHECKLIST.md](../../AUTHORING-CHECKLIST.md) の分割検討項目が「高リスク変更だけ」の節に閉じており、通常の複合依頼や調査・実装・評価の組み合わせで参照されない。
- 分割すべき境界と、分割しすぎない歯止めの基準がない。

## 変更範囲

- 対象
    - `tasks/AUTHORING-CHECKLIST.md`（分割の判断基準と過剰分割の歯止めを追加）
    - `.claude/commands/new-task.md`（既定での分割検討、`--depends` 例示、依存整理と報告要点の追記）
    - `.claude/agents/task-reviewer.md`（独立責務・異種検証段階の混在に対する分割指摘を追記）
    - `.agents/CUSTOMIZATIONS.md`（独自変更の記録更新）
    - `npm run gen:codex` による生成物（`.agents/skills/new-task/SKILL.md`、`.codex/agents/task-reviewer.toml` 等）
- 今回行わないこと
    - `scripts/tasks/newTask.mjs` などタスク管理スクリプトの仕様変更
    - 既存タスクの再分割

## 完了条件

- [x] [AUTHORING-CHECKLIST.md](../../AUTHORING-CHECKLIST.md) に、分割する目安（検証方法・待ち要因の分離、独立領域の横断、先行結果で後続内容が変わる段階、完了条件の肥大化）と、分割しない目安（同一責務の実装・対象テスト・同期文書の一体化、単一モジュールの局所変更）を簡潔に追記する。
- [x] [.claude/commands/new-task.md](../../../.claude/commands/new-task.md) に、1回の対象確認と1コミットで完結しにくい複合依頼は明示指示がなくても複数タスクへ分割し `--depends` で結ぶ旨、不要な直列依存を作らない旨、単一タスク指定や小さな変更では分割しない旨、および複数起票時に `tasks:index` 実行と依存順・初回着手タスクの報告を行う旨を追記する（詳細基準は `AUTHORING-CHECKLIST.md` へ参照させる）。
- [x] [.claude/agents/task-reviewer.md](../../../.claude/agents/task-reviewer.md) に、独立した責務や異なる検証段階が1タスクへ詰め込まれている場合は分割を指摘する旨を1句追加する。
- [x] [.agents/CUSTOMIZATIONS.md](../../../.agents/CUSTOMIZATIONS.md) を更新し、`npm run gen:codex` と `npm run gen:codex:check` で生成物の同期を確認する。
- [x] `npm run tasks:check`、`npm run tasks:fixlinks -- --check`、変更Markdownの Prettier 検査がすべて通過する。

## 確認結果

- `tasks/AUTHORING-CHECKLIST.md` に「タスク分割の判断基準」を新設し、`.claude/commands/new-task.md`、`.claude/agents/task-reviewer.md`、`.agents/CUSTOMIZATIONS.md` を更新のうえ `npm run gen:codex` で生成物を同期した。
- `npm run gen:codex:check`（6件最新・orphanなし）、`node_modules/.bin/prettier --check`、`npm run tasks:fixlinks -- --check`、`npm run tasks:done -- tasks/task-management/task-261214024606-new-task-auto-split-criteria`（`tasks:check`・`tasks:index:check` 含む）がすべて通過した。
