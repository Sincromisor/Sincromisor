# check:mdの対象にCopilot指示書と手書きスキル文書を追加する

## 背景 / 目的

直前の入口文書整理と Markdown 検査最適化で、`npm run check:md` の対象選定を [scripts/tasks/markdownFiles.mjs](../../../scripts/tasks/markdownFiles.mjs) に集約したが、保守対象である次の 2 ファイルが検査対象から漏れている（根拠: ユーザー要求および現行文書運用との不整合）。

- [.github/copilot-instructions.md](../../../.github/copilot-instructions.md): 入口文書として整理したばかりだが、`.github/` 配下のため `check:md` / `format:md` の対象外になっている。
- [.agents/skills/playwright-cli/SKILL.md](../../../.agents/skills/playwright-cli/SKILL.md): [AGENTS.md](../../../AGENTS.md) および [tasks/codex-cli.md](../../codex-cli.md) で直接編集対象と位置づけられているが、`markdownFiles.mjs` には `new-task` / `run-task` しか列挙されていない。

## 完了条件（受け入れ条件）

- [x] [scripts/tasks/markdownFiles.mjs](../../../scripts/tasks/markdownFiles.mjs) が `.github/copilot-instructions.md`（または `.github/` 配下の Markdown）と `.agents/skills/playwright-cli/SKILL.md` を通常・全量いずれの検査・整形対象にも含める。
- [x] [`scripts/tasks/__tests__/markdownFiles.test.mjs`](../../../scripts/tasks/__tests__/markdownFiles.test.mjs) に上記対象が選定されることの単体テストが追加されている。
- [x] `npm run tasks:test`、`npm run check:md`、`npm run tasks:fixlinks -- --check`、`npm run gen:codex:check` がすべて成功する。

- [x] `npm run tasks:check:structure` が成功する。

## 設計判断

- `.github/` 配下は現在 `copilot-instructions.md` のみだが、`markdownFiles(".github", true)` としておけば将来 PR テンプレート等の Markdown を追加しても自動で整形検査に含まれる。
- `.agents/skills/playwright-cli/references/` 配下は外部スキル由来の参照資料を含むため、保守対象の入口である `.agents/skills/playwright-cli/SKILL.md` を明示追加する。

## スコープ境界

- **対象**:
    - `scripts/tasks/markdownFiles.mjs`
    - `scripts/tasks/__tests__/markdownFiles.test.mjs`
- **非対象**:
    - `.agents/skills/playwright-cli/references/` 配下の書き換えや整形
    - `tasks/` 配下の対象選定ルールの変更

## 実装方針

- `scripts/tasks/markdownFiles.mjs` の固定対象リストへ `...markdownFiles(".github", true)` と `".agents/skills/playwright-cli/SKILL.md"` を追加する。
- `scripts/tasks/__tests__/markdownFiles.test.mjs` に `.github/copilot-instructions.md` と `.agents/skills/playwright-cli/SKILL.md` の選定確認を追加する。

## テスト

リポジトリルートで次を実行する。

```sh
npm run tasks:test
npm run check:md
npm run tasks:fixlinks -- --check
npm run gen:codex:check
npm run tasks:check:structure
```

## ドキュメント同期の要否

- 不要（[tasks/README.md](../../README.md) と [.agents/CUSTOMIZATIONS.md](../../../.agents/CUSTOMIZATIONS.md) の「タスク外の従来対象」の説明と矛盾せず、既存の運用対象への検査漏れ解消にとどまるため）。

## 実装・確認結果

- 固定対象に `.github/` 配下の Markdown と `.agents/skills/playwright-cli/SKILL.md` を追加した。
- 通常・全量の両方で Copilot 指示書と Playwright CLI スキル文書が選定され、`references/` 配下が除外されることを単体テストで確認した。
- コメント点検: PASS。参照資料を除外する理由を選定箇所に記載した。

| 確認コマンド                        | 結果                                                        |
| ----------------------------------- | ----------------------------------------------------------- |
| `npm run tasks:test`                | 成功（132 件、失敗 0 件）                                   |
| `npm run check:md`                  | 成功（203 件）                                              |
| `npm run tasks:fixlinks -- --check` | 成功（壊れリンク・未解決アンカー 0 件）                     |
| `npm run gen:codex:check`           | 成功（6 件すべて最新、孤立した生成物なし）                  |
| `npm run tasks:check:structure`     | 成功（警告・失敗 0 件、既存のフロントエンド超過一覧 31 件） |

初回の単体テストと Markdown 検査は実行環境の子プロセス制限で失敗したため、制限を解除した実行環境で再実行し、成功を確認した。
