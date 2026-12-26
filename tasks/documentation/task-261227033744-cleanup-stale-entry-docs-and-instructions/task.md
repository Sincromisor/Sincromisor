# 陳腐化した入口文書と孤立メモを整理する

## 背景 / 目的

リポジトリの入口や `documents/` 直下に、現行構成と矛盾する指示書やどこからも辿れない孤立文書が残っており、人やエージェントが誤った前提で作業する原因になっている（根拠: ユーザー要求および現行設計との矛盾）。

- [.github/copilot-instructions.md](../../../.github/copilot-instructions.md) は `AGENTS.md` と二重管理のまま陳腐化しており、`sincromisor-server` を Python のみと記述（Go の `sincro-rtc` や Node.js の `agent-server` に言及なし）、さらに TypeScript 欄で「フレームワークを使用せず、プレーンなTypeScriptで実装」と上段の React 記述および現行実装と矛盾している。
- `README_Codex.md`（移設先: [Codex CLI対応](../../codex-cli.md)） はルート直下に置かれているが、`tasks/` 配下の過去記録を除き他文書から一切リンクされていない。
- `documents/INSTALL.md`（他文書から未参照で `README.md`・`documents/guides/` と役割重複）、`documents/memo.md`（削除済み旧 Python RTC の調査メモで未参照）、`documents/tasks/README.md`（移行完了後のリダイレクト案内）が `documents/` 直下に残存している。

## 完了条件（受け入れ条件）

- [x] [.github/copilot-instructions.md](../../../.github/copilot-instructions.md) の現行構成との矛盾（Python のみ・プレーン TypeScript 指定）と `AGENTS.md` との重複記述が解消されている（`AGENTS.md` を参照する最小の入口へ整理、または不要であれば廃止）。
- [x] `README_Codex.md` の配置と導線が整理されている（開発者・エージェント運用文書として適切な位置へ移設して [tasks/README.md](../../README.md) や [.agents/CUSTOMIZATIONS.md](../../../.agents/CUSTOMIZATIONS.md) からリンクする、または現行手順と重複する内容を整理して入口から辿れるようにする）。
- [x] `documents/INSTALL.md`、`documents/memo.md`、`documents/tasks/README.md` について、現役の導線と重複・役割終了したものを廃止または保管領域（`documents/design/archive/` 等）へ移設し、`documents/` 直下の構成が現行文書群（`design/`, `guides/`, `migration/`, `research/`, `rules/`, `images/`）に揃っている。
- [x] 変更後のリポジトリ全体で Markdown リンク切れが発生していない（`npm run tasks:fixlinks -- --check` が成功する）。

## 設計判断

- `.github/copilot-instructions.md` は GitHub Copilot が自動参照する既定パスであるため、削除する場合は Copilot 運用への影響がないか確認し、残す場合も技術スタックや規約を複製せず [AGENTS.md](../../../AGENTS.md) への最小の誘導だけに留めて再陳腐化を防ぐ。
- `documents/memo.md` のような削除済み旧実装のメモは、`documents/` 直下に残さず `documents/migration/pion/` 配下への保管または削除を選ぶ（削除済み実装の記録が [documents/migration/pion/README.md](../../../documents/migration/pion/README.md) に既に十分な場合は削除を優先し、負債を残さない）。
- `README_Codex.md` を移動または削除する場合は、[scripts/gen/genCodex.mjs](../../../scripts/gen/genCodex.mjs) や [package.json](../../../package.json)（`check:md` のグロブ）に影響がないかも確認する。

## スコープ境界

- **対象**:
    - `.github/copilot-instructions.md`
    - `README_Codex.md`
    - `documents/INSTALL.md`、`documents/memo.md`、`documents/tasks/README.md`
    - 移設・削除に伴うリンク元の同期（`tasks/README.md`、`.agents/CUSTOMIZATIONS.md`、`documents/design/index.md` 等）
- **非対象**:
    - `documents/design/archive/legacy-flat/` や `documents/research/` 配下の本文書き換え
    - 本番コード・設定ファイルの変更

## 実装方針

- 対象 5 ファイルの参照元を `git grep` で確認し、リンクが張られている箇所（過去アーカイブ含む）への影響を把握する。
- `.github/copilot-instructions.md` を最小の入口へ書き換えるか削除する。
- `README_Codex.md` を移設または統合し、`tasks/README.md` / `.agents/CUSTOMIZATIONS.md` から辿れるようにする。
- `documents/INSTALL.md`・`documents/memo.md`・`documents/tasks/README.md` を整理し、変更した Markdown を Prettier で整形する。

## テスト

リポジトリルートで次を実行する。

```sh
node_modules/.bin/prettier --check <変更・追加したMarkdownファイル...>
npm run tasks:fixlinks -- --check
npm run gen:codex:check
```

## ドキュメント同期の要否

- 要（本タスク自体が入口文書・孤立文書の整理であり、移動・廃止先のリンクを `tasks/README.md`、`.agents/CUSTOMIZATIONS.md`、`documents/design/index.md` の該当箇所へ同期する）。

## 実装・確認結果

### 実装

- Copilotの既定パスを維持し、AGENTS.md、タスク管理、設計索引への誘導に絞った。
- Codex CLI対応文書を [tasks/codex-cli.md](../../codex-cli.md) に移設した。生成対象と手書きスキルの区別、モデル対応、フックの既知の制約を整理し、タスク管理と独自変更の両方からリンクした。
- 導入手順は [README.md](../../../README.md) と [ネットワーク利用ガイド](../../../documents/guides/network-deployment.md) に集約済みである。旧Python RTCのプロセス構成と資源解放に関する経緯は [Pion移行記録](../../../documents/migration/pion/README.md) から辿れる。旧タスク移行案内も役割を終えているため、対象の3文書を削除した。空の `documents/tasks/` も削除し、直下は指定の6ディレクトリとなった。
- `git grep` で対象5ファイルの参照元を調査した。過去の文書一覧のリンクを移設先または廃止済みの表記に更新し、当時のファイル名を記した履歴は保持した。設計索引には現行導入手順・Pion移行記録への既存の導線があり、削除・移設対象への参照はなかった。
- `scripts/gen/genCodex.mjs` の説明コメントを移設先に同期した。生成処理自体は文書の配置に依存しない。`scripts/tasks/markdownFiles.mjs` は `tasks/` 直下のMarkdownを検査対象に含めるため、対象選定の変更は不要である。

### 確認結果

| 確認                                                                     | 結果                                               |
| ------------------------------------------------------------------------ | -------------------------------------------------- |
| `node_modules/.bin/prettier --check <変更・追加したMarkdownファイル...>` | PASS（Copilot指示書を含む6ファイル）               |
| `npm run check:md`                                                       | PASS（204ファイル）                                |
| `npm run tasks:fixlinks -- --check`                                      | PASS（修正候補・未解決リンク・未解決アンカーなし） |
| `npm run gen:codex:check`                                                | PASS（生成物6件、不要な生成物なし）                |
| `npm run tasks:test`                                                     | PASS（132件すべて成功）                            |
