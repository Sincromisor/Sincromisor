# 完了済みタスクのMarkdown検査を分離し新規カテゴリを標準化する

## 背景 / 目的

リポジトリの作業効率を阻害しているタスク領域の肥大化とカテゴリ乱立を解消する（根拠: ユーザー要求および実行上の制約）。

- 追跡ファイル全 6,071 件のうち `tasks/` が 4,046 件（66.6%）、Markdown 全 2,468 件のうち `tasks/` が 2,293 件（92.9%）を占めており、938 件中 933 件が完了済み（`done` / `cancelled` / `superseded`）である。
- `npm run check` および `npm run gate` が呼び出す `npm run check:md` は毎回 `tasks/**/*.md` 全体を Prettier で検査するため、実測で約 25 秒かかる（`tasks/` を除くと約 6.5 秒）。完了済みタスクは `scripts/tasks/doneTask.mjs` で完了時に整形済みであり、通常検査のたびに再走査する必然性がない。
- `tasks/` 配下が 26 カテゴリに細分化・重複しており（例: `docs` / `documentation` / `design-documents`、`frontend` 系 6 カテゴリ、`rtc` / `rtc-maintenance` / `sincro-rtc`、`backend` / `server`）、新規起票時に配置先の判断コストが高い。

## 完了条件（受け入れ条件）

- [x] 通常の `npm run check:md`（および対応する `npm run format:md`）が、完了済みタスク配下の未変更 Markdown を毎回全走査せず、進行中タスク（`open` / `blocked`）・変更されたタスク Markdown・`tasks/` 直下および各カテゴリ `index.md`・設計やコード側の Markdown を対象に検査できる。
- [x] 全タスクを含む全量 Markdown 検査が必要な場合の明示コマンド（例: `npm run check:md:all`）が `package.json` に用意されている。
- [x] `scripts/tasks/newTask.mjs` が重複・役割終了済みの旧カテゴリへの新規起票を抑止し（または標準カテゴリを案内し）、`tasks/README.md` に新規起票で使う標準カテゴリ一覧が記載されている。
- [x] 既存の完了済みタスクディレクトリは移動・改名せず、既存の相対リンク・`Refs:`・`tasks:check`・`tasks:index:check` がそのまま通る。
- [x] 単体テスト（`npm run tasks:test`）および `npm run check:md`・`npm run tasks:check`・`npm run tasks:index:check` が成功し、`npm run check:md` の実行時間が現状（約 25 秒）より短縮されている。

## 設計判断

- 既存の完了済みタスクは相対リンクや履歴参照を壊さないため物理移動・カテゴリ統合しない。新規起票の入口（`newTask.mjs` と `tasks/README.md`）で標準カテゴリへ収束させる。
- 通常の `check:md` の対象選定スクリプトは `scripts/tasks/` 配下へ追加し、`package.json` から呼び出す。完了済みタスクを後から編集した場合の検査漏れを防ぐため、進行中タスクに加えて Git の差分（作業ツリーおよびステージ済みの変更済み `tasks/**/*.md`）も検査対象に含める。
- どのカテゴリを標準として残し、どれを新規起票の凍結対象とするかの細かな仕分けは、現在の件数と役割（`backend`, `frontend`, `sincro-rtc`, `infrastructure`, `documentation`, `task-management`, `performance`, `bug`, `dependency-security` 等）を踏まえて実装時に確定する。

## スコープ境界

- **対象**:
    - [package.json](../../../package.json) の `check:md` / `format:md` / 全量検査スクリプト
    - `scripts/tasks/` 配下の Markdown 対象選定処理、[newTask.mjs](../../../scripts/tasks/newTask.mjs)、およびその単体テスト（`scripts/tasks/__tests__/`）
    - [tasks/README.md](../../README.md) と [.agents/CUSTOMIZATIONS.md](../../../.agents/CUSTOMIZATIONS.md) の該当箇所
- **非対象**:
    - 既存完了済みタスクのディレクトリ移動、リネーム、削除、別ブランチ退避
    - `tasks/index.md` の出力構造の大幅変更

## 実装方針

- `scripts/tasks/` に Markdown 対象ファイルを抽出するスクリプトを追加し、以下を対象として Prettier を呼び出す。
    - ルート・`.agents/`・`.claude/`・`documents/`・`sincromisor-server/`・`sincromisor-frontend/`・`utils/` の現行対象 Markdown
    - `tasks/` 直下の Markdown と `tasks/*/index.md`
    - `status` が `open` または `blocked` のタスクディレクトリ配下の Markdown
    - `git status --porcelain`（または差分取得）で変更・追加されている `tasks/**/*.md`
- `scripts/tasks/newTask.mjs` に新規起票を凍結するレガシーカテゴリ（または標準カテゴリ定義）を導入し、凍結カテゴリ指定時は推奨カテゴリをエラーメッセージで案内する（必要時の明示フラグの要否は実装時に判断する）。
- 対象選定・凍結カテゴリ拒否の単体テストを `scripts/tasks/__tests__/` に追加する。

## テスト

リポジトリルートで次を実行する。

```sh
npm run tasks:test
npm run tasks:check
npm run tasks:index:check
npm run check:md
```

- 進行中タスク配下および `tasks/` 外の Markdown に意図的な整形崩れを置いたときに `npm run check:md` が検出し、完了済みタスクは未変更なら走査対象外であることを単体テストまたは実行結果で確認する。

## ドキュメント同期の要否

- 要: [tasks/README.md](../../README.md)（標準カテゴリ一覧と `check:md` / `check:md:all` の使い分け）、[.agents/CUSTOMIZATIONS.md](../../../.agents/CUSTOMIZATIONS.md)（`newTask.mjs` や検査構成の独自変更差分）、[documents/rules/coding-md.md](../../../documents/rules/coding-md.md)（全体 Markdown 検査の案内）。

## 実装・確認結果

- 通常のMarkdown検査・整形は進行中タスクとGit差分を対象に加え、完了済みタスクの未変更文書の再帰探索を省いた。全量モードも追加した。
- 標準9カテゴリを定義し、凍結17カテゴリへの新規起票は推奨先を表示して拒否する。
- `npm run tasks:test` は132件成功。隔離した一時ディレクトリで進行中・変更済み・未変更の完了済みタスクの整形崩れを検証し、終了時に一時ディレクトリを削除した。
- `npm run tasks:check` は944タスク、`npm run tasks:index:check` は26カテゴリの索引で成功した。
- `npm run check:md` は209件、実測7.14秒で成功した（背景記載の約25秒に対して約71%短縮）。
- `npm run tasks:fixlinks -- --check` は成功した。
