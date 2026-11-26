# 残存ワークツリーブランチ・旧移行スクリプト・カテゴリ検証を整理する

## 背景と目的

長期運用に伴い、タスク管理周辺に次の3つの保守上の負債が蓄積している。

1. 専用ワークツリー運用（`eval:worktree`）がワークツリー削除後もブランチを保持する仕様のため、ローカルに `codex/*` ブランチが多数（80本超）残存しており、マージ済みブランチを安全に一括整理する手段がない。
2. 旧レイアウト移行用の `scripts/tasks/migrateLegacyTasks.mjs` と `scripts/tasks/migrateReviewedSha.mjs` が役割を終えた後も `package.json` の常用スクリプトに残っている。
3. `scripts/tasks/newTask.mjs` が存在しない `<category>` 指定を無確認で受け入れるため、表記ゆれによる重複カテゴリ（`docs` / `documentation` / `design-documents`、`rtc` / `rtc-maintenance` / `sincro-rtc`、`server` / `backend` など）が増殖しやすい。

後方互換性より負債を残さないプロジェクト方針に従い、不要物の整理手段と誤作成防止を整える。

## 完了条件

- [x] `scripts/eval/setupWorktree.mjs`（または専用サブコマンド `prune-branches`）に、`package.json` の `taskBranchPrefix`（`codex/`）を持つローカルブランチのうち、現在の HEAD（または指定基点ブランチ）へマージ済みかつ使用中ワークツリーを持たないものを一覧表示（既定はドライラン、`--apply` で削除）する機能を追加する。
- [x] `scripts/tasks/newTask.mjs` で既存の `tasks/<category>` に存在しない新規カテゴリが指定された場合、既存カテゴリ一覧を表示してエラー終了し、意図的な新設時のみ `--allow-new-category` フラグで作成できるようにする。
- [x] 役割を終えた `migrateLegacyTasks.mjs` と `migrateReviewedSha.mjs`（および `package.json` の `tasks:migrate:*` スクリプト）を廃止し、`setMetaCustomFields.test.mjs` 内の `migrateReviewedSha.mjs` 依存テストを整理または `setMeta.mjs` / `lib.mjs` のテストへ置き換える。
- [x] [タスク管理文書](../../README.md) と [独自変更記録](../../../.agents/CUSTOMIZATIONS.md) を更新し、追加機能の単体テストを実装する。

## 変更範囲

- 対象: `scripts/eval/setupWorktree.mjs`、`scripts/eval/__tests__/`、`scripts/tasks/newTask.mjs`、`scripts/tasks/migrateLegacyTasks.mjs`（削除）、`scripts/tasks/migrateReviewedSha.mjs`（削除）、`scripts/tasks/__tests__/setMetaCustomFields.test.mjs`、`package.json`、`tasks/README.md`、`.agents/CUSTOMIZATIONS.md`。
- 非対象: 既存の25カテゴリ配下にある完了済みタスクディレクトリの移動・リネーム（Git履歴と既存リンクへの影響が大きいため本タスクでは行わず、新規の意図しないカテゴリ増殖防止に絞る）、未マージブランチの強制削除。

## 設計判断

- ローカルに現在残っている `codex/*` ブランチの実削除（`--apply` 実行）は、ユーザーのローカルGit状態を変更するため、本タスクのスクリプト実装ではドライラン確認までを必須確認とし、実削除コマンドの提供によっていつでも安全に掃除できる状態にする（またはユーザー指示がある場合に実行する）。

## 確認方法

- `npm run tasks:test`、`node --test scripts/eval/__tests__/*.test.mjs`、`npm run eval:worktree -- prune-branches`（ドライラン）を実行する。
- `npm run tasks:check`、`npm run tasks:index`、`npm run tasks:index:check`、および変更ファイルの整形確認を実行する。

## 確認結果

- `npm run tasks:test` と `node --test scripts/eval/__tests__/*.test.mjs` を実行し、`prune-branches` のドライラン・`--apply` 削除・使用中および未マージブランチ保護、`newTask.mjs` の未登録カテゴリ拒否と `--allow-new-category` 許可、`setMeta.mjs` の旧 `meta.yaml` 補完を確認した。
- `npm run eval:worktree -- prune-branches`（ドライラン）を実行し、マージ済みの `codex/*` ブランチ候補と `prunable` ワークツリー紐づきブランチの除外案内を確認した（ローカル実ブランチの削除は設計判断どおり未実行）。
- `package.json` の Biome 検査、変更 Markdown の Prettier 検査、`npm run tasks:index`、`npm run tasks:index:check`、`npm run tasks:check` がすべて成功した。
