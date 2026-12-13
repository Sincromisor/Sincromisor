# 評価・採否フローの交絡や形式完了を防ぎコストとの釣り合いを明文化する

## 目的

調査・比較・評価・技術採否の一連のフロー（起票、タスクレビュー、実装、評価）で起きやすい「交絡した比較」「形式上の完了（やったことにする対応）」「下流の留保を上位で否定根拠へすり替える現象」「既存実装の過大評価」を、通常の局所変更の負荷を増やさずに防ぐ規律へ更新する。

### 解決する問題

- 「最小変更・過剰検査の抑制」の規律が、評価・採否タスクで必要な対照群・実入力分布・全体比率の確認まで省く口実として誤用されやすい。
- 比較評価で「技術本体の効果・コスト」と「前処理・辞書・配置形態の効果・コスト」が交絡しても、文面照合中心の確認では見過ごされる。
- 下流の評価タスクで「未確認・検出力不足」と留保した事項が、上位の総合評価・ADRで「効果なし・不採用」の根拠へすり替わる抜け道がある。
- 一方で、すべての通常変更へ独立レビューや網羅試験を広げると、個人開発としての実装・評価コストが過大になる。

## 変更範囲

- 対象
    - `tasks/workflow-reference.md`（評価タスクの完了判断へ交絡分離・標本健全性・留保すり替え禁止・コストとの釣り合いを明文化）
    - `tasks/AUTHORING-CHECKLIST.md`（最小化ルールと必須根拠の境界、禁止条件の記載、方針決定の節目での独立確認）
    - `.claude/commands/new-task.md`、`.claude/commands/run-task.md`（入口の簡潔な参照・節目限定ルールの同期）
    - `.claude/agents/task-reviewer.md`、`.claude/agents/impl-evaluator.md`、`.claude/agents/task-implementer.md`（反証観点と代表的な実入力スモーク確認）
    - `.agents/CUSTOMIZATIONS.md`（独自変更の記録更新）
    - `npm run gen:codex` による生成物（`.agents/skills/`、`.codex/agents/` 等）
- 今回行わないこと
    - 通常の局所変更に対する専用ワークツリー・独立レビュー・`npm run gate` の必須化
    - タスク管理スクリプトの動作変更や新しい機械検査ルールの追加

## 完了条件

- [x] [workflow-reference.md](../../workflow-reference.md#調査比較評価タスクの完了判断) に、交絡の切り分け（対象技術と前処理・配置コストの分離、既存維持の暗黙優遇禁止）、標本の妥当性（実入力分布・同一出力の盲検混入禁止・影響度区別）、留保すり替え禁止、およびコストとの釣り合い（判断を左右する最小条件に絞る）を簡潔に追記する。
- [x] [AUTHORING-CHECKLIST.md](../../AUTHORING-CHECKLIST.md) に、最小化ルールを根拠に必須の対照群・実入力境界例・全体比率を削らないこと、抜け道になりやすい妥協を必要に応じて禁止条件として書くこと、および比較設計・採否の節目では独立確認を検討する一方、通常変更には一律強制しないことを明記する。
- [x] `.claude/commands/` と `.claude/agents/` を更新し、通常の局所変更の負荷を増やさずに、比較設計・採否の節目で反証観点（交絡・標本健全性・システム全体整合・留保すり替え）が働くようにし、入力依存の実装では代表的な実入力を少数通して出力確認する旨を揃える。詳細規約は入口へ複製しない。
- [x] `.agents/CUSTOMIZATIONS.md` を更新し、`npm run gen:codex` と `npm run gen:codex:check` で生成物の同期を確認する。
- [x] `npm run tasks:check`、`npm run tasks:fixlinks -- --check`、対象Markdownの Prettier 検査がすべて通過する。

## 確認結果

- `tasks/workflow-reference.md`、`tasks/AUTHORING-CHECKLIST.md`、`.claude/commands/{new-task,run-task}.md`、`.claude/agents/{task-reviewer,impl-evaluator,task-implementer}.md`、`.agents/CUSTOMIZATIONS.md` を更新し、`npm run gen:codex` で `.agents/skills/` と `.codex/agents/` を同期した。
- `npm run gen:codex:check`: 6件すべて最新（orphanなし）を確認。通常変更への一律独立評価・専用ワークツリー・`npm run gate` 強制が混入していないことを差分で確認した。
- `node_modules/.bin/prettier --check`（変更Markdown全件）、`npm run tasks:fixlinks -- --check`、`npm run tasks:done -- tasks/task-management/task-261214023649-prevent-proforma-evaluation`（`tasks:check`・`tasks:index:check` を含む）がすべて通過した。
