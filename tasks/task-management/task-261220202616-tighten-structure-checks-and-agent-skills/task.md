# 構造検査の多言語化と例外肥大抑止・タスク管理スキルと規約の簡潔化

## 背景 / 目的

コーディングエージェントによる連続タスク実装において、以下の仕組み上の弱点が構造負債を誘発していた。

- 変更ファイルの機械的構造検査がフロントエンド TS/TSX のみに偏り、Python / Go にはファイル長・禁止ファイル名の検査がない。
- `structure-threshold-exception` を一度付けると以後の行数増加が制限されず、例外ファイルが肥大化し続ける。また 300 行回避のために `*Helpers.*` 等の寄せ集めファイルが新設されやすい。
- `run-task` 完了手順に構造検査が含まれておらず、テスト規約にも `Object.create` / `__new__` / `["private"]` による非公開内部バイパスの抑止が明記されていない。

文書やスキルの肥大化を避けながら、ルール・スキル・機械検査を簡潔かつ実効的に調整する。

## 完了条件（受け入れ条件）

- [x] `checkFrontendStructure.mjs` に「既存超過例外ファイルの行数増加の拒否」と「`*Helpers`/`*Utils`/`*Common` の新規ファイル名拒否」を追加する。
- [x] フロントエンド TS/TSX に加え Python / Go の変更ファイルを対象とする `scripts/tasks/checkStructure.mjs`（`npm run tasks:check:structure`）を追加し、単体テストで検証する。
- [x] `documents/rules/code-structure.md`・`coding-ts.md`・`coding-py.md`・`tasks/README.md`・`tasks/AUTHORING-CHECKLIST.md`・`.claude/commands/run-task.md` を簡潔に更新し、`npm run gen:codex` で `.agents/skills/` と `.codex/` を同期する。
- [x] `npm run tasks:test`・`npm run gen:codex:check`・`npm run tasks:check`・`npm run tasks:fixlinks -- --check`・`npm run check:md` がすべて通過する。

## 設計判断

- Python / Go は [code-structure.md](../../../documents/rules/code-structure.md) §1 に合わせ、空行・コメント・import/package 宣言を除いたコード行数 300 行をハード閾値とする。フロントエンド TS/TSX は従来どおり物理 300 行を維持する。
- 既存のレガシー超過ファイルや既存 `*Helpers` ファイルは編集だけで壊さず、「例外ファイルの基準コミットからの純増」と「新規追加の禁止ファイル名」だけを厳格に拒否する。
- ルール・スキルは 1 箇所を正本とし、参照リンクで繋いで本文の肥大化を防ぐ。

## スコープ境界

- 対象: `scripts/tasks/checkFrontendStructure.mjs`、`scripts/tasks/checkStructure.mjs`、関連テスト、`package.json`、`documents/rules/{code-structure,coding-ts,coding-py}.md`、`tasks/{README,AUTHORING-CHECKLIST}.md`、`.claude/commands/run-task.md` と同期生成物。
- 対象外: サービス本体コード・ディレクトリ配置・`pyproject.toml` の変更（後続タスクとして起票・実行する）。

## 実装方針

- `checkFrontendStructure.mjs` で `git show <base>:<path>` から基準行数を取得し、既存超過例外ファイルの増加と新規禁止ファイル名を検出する。
- `checkStructure.mjs` でフロントエンド検査を呼び出しつつ、Python / Go の変更対象を共通の基準（コード 300 行上限・例外純増拒否・新規禁止ファイル名拒否）で検査する。

## テスト

- `npm run tasks:test`: PASS（130 passed）
- `npm run tasks:check:frontend-structure`: PASS
- `npm run tasks:check:structure`: PASS
- `npm run gen:codex:check`: PASS（6 件最新、orphan なし）
- `npm run tasks:fixlinks -- --check`: PASS（壊れリンク・未解決アンカー 0 件）
- `npx --prefix sincromisor-frontend prettier --check`（変更 Markdown 全件）: PASS
- コメント点検: PASS（新設・変更スクリプトの冒頭・関数コメントを確認）

## ドキュメント同期の要否

ルール文書・スキル原本・タスク管理手順の更新自体が対象であり、`.claude/` 更新後に `npm run gen:codex` で生成物を同期する。
