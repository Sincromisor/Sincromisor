# コミットメッセージ規約の整理とAgentトレーラー対応

## 背景 / 目的

従来のコミットメッセージ規約と検査（`scripts/git/checkCommitMessage.mjs`）は、過去のエージェントの癖を抑えるために「一段落一行の強制（本文内の改行・箇条書き禁止）」「変更理由・主な変更・確認コマンド・残リスクの直列記載」「`Refs:` / `BREAKING CHANGE:` 以外の独自フッター禁止」を課していた。その結果、長大な1行本文と「〜を確認し、既知の残リスクはない。」という定型句で変更意図が読みづらくなり、使用したエージェントの版やモデルも履歴に残せなかった。

Antigravity の導入に合わせて規約と検査を整理し、読みやすい日本語本文（段落分け・箇条書き可）と、手動作業や他のエージェント（Claude Code / Codex 等）を妨げない `Agent:` トレーラー記録を導入する。

## 完了条件（受け入れ条件）

- [x] `AGENTS.md`、`tasks/README.md`、`tasks/commit-convention.md` が、変更理由と主な変更内容を中心とする日本語本文（複数段落・箇条書き可）を定め、定型的な確認コマンド列挙や「既知の残リスクはない」の記載を不要としている。
- [x] `Agent: <ハーネス名> [<バージョン>] [(<モデル名>)]` トレーラーが規約と `checkCommitMessage.mjs` で許可され、`Agent:` がない手動コミットや別エージェント環境でも検査が失敗しない。
- [x] `.githooks/prepare-commit-msg`（`scripts/git/prepareCommitMessage.mjs`）がエージェント実行環境の環境変数から公開可能なハーネス名・バージョンを自動補完し、手動環境・マージ・スカッシュ・未記入テンプレートでは無変更で通過する。
- [x] `package.json`（`taskClose.commitTemplate`）、`scripts/tasks/lib.mjs`、`scripts/tasks/closeTask.mjs`、`scripts/tasks/reindex.mjs`、`.agents/CUSTOMIZATIONS.md` が新規約と同期している。
- [x] 単体テスト（`npm run tasks:test`）、既存コミットおよび新形式に対する `commit:check`、リンク検査、Markdown・JS 整形検査が合格する。

## 設計判断

- `Agent:` トレーラーは任意フッターとし、ハーネス名の固定語彙検査は行わない（空値のみ拒否）。これにより Claude Code、Codex、手動コミットのいずれでもブロックされない。
- バージョン番号の手書き誤記やスクリプト自動コミット（`tasks:close` / `tasks:reindex`）での記載漏れを補うため、`.githooks/prepare-commit-msg` で `ANTIGRAVITY_AGENT=1`（および `ANTIGRAVITY_LS_VERSION`）、`CLAUDECODE=1`、`CODEX_*` を検知して補完・挿入する。公開境界（`tasks/publication-boundary.md`）に従い、トークン・会話ID・ホスト情報は参照せず、バージョン文字列は英数字と記号（`A-Za-z0-9._+-`）のみ受理する。
- 構造用の文字列 `\n` 埋め込み拒否、英語見出しラベル（`Why:` 等）拒否、件名の Conventional Commits + 日本語検査、`Refs:` のタスクID実在確認（`--file` 時）は退行防止の安全網として `checkCommitMessage.mjs` に維持する。

## スコープ境界

コミットメッセージ規約文書、Git フック、コミット検査・補完スクリプト、タスク完了・索引自動コミット雛形、および対応する単体テストを対象とする。過去のコミット履歴の書き換えは行わない。

## 実装方針

- `scripts/git/checkCommitMessage.mjs` で一段落一行の制限を撤廃し、段落区切り（空行1行）・箇条書き・`Agent:` フッターを許可する。
- `scripts/git/prepareCommitMessage.mjs` と `.githooks/prepare-commit-msg` を追加し、既存 `Agent:` 行へのバージョン補完および未記載時の `Refs:` 直前への挿入を実装する。
- `package.json`、`scripts/tasks/lib.mjs`、`scripts/tasks/closeTask.mjs`、`scripts/tasks/reindex.mjs` の定型コミット文から不要な確認コマンド定型句を除去し、`AGENTS.md`、`tasks/README.md`、`tasks/commit-convention.md`、`.agents/CUSTOMIZATIONS.md` を同期する。

## テスト・確認結果

- `npm run tasks:test`: 全単体テスト（`checkCommitMessage.test.mjs`、`prepareCommitMessage.test.mjs`、`closeCommitBody.test.mjs` を含む）PASS
- `node scripts/git/checkCommitMessage.mjs HEAD~10..HEAD`: 既存コミット互換性 PASS
- `npm run tasks:close -- tasks/task-management/task-261127005356-refine-commit-message-convention verdict=PASS attempts=1 --dry-run`: 完了コミット雛形表示確認 PASS
- `npm run tasks:fixlinks -- --check`: リンク・見出しアンカー整合性 PASS
- `npm run gen:codex:check`: Codex 生成物同期状態 PASS
- Biome（変更 JS / JSON）および Prettier（変更 Markdown）検査: PASS
- コメント点検: PASS

## ドキュメント同期の要否

必要。`AGENTS.md`、`tasks/README.md`、`tasks/commit-convention.md`、`.agents/CUSTOMIZATIONS.md` を本コミットで同期済み（公開API・通信契約への変更はない）。
