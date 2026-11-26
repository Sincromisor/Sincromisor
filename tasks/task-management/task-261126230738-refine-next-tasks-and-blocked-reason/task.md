# 次タスク抽出のカテゴリ絞り込みと停止理由の記録・表示を整える

## 背景と目的

現在の `npm run tasks:next` には次の2つの運用上の支障がある。

1. カテゴリ絞り込み機能がなく、特定の機能領域（例: `multimodal-asr`）に集中して作業している間も、無関係なカテゴリの古い `open` タスクが常に最優先の推奨枠（`▶ 次に実行すべき`）に表示される。
2. `meta.yaml` に停止理由や解除条件（特定ハードウェア・実機環境待ちなど）を記録する標準フィールドがないため、[M1 MacBook Airでの基準値取得タスク](../../character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) のように特定の機材がなければ着手できないタスクが `open` のまま残され、別環境での開発中も常に推奨1位を占有している。また、`BLOCKED` 一覧でもタイトルしか表示されず解除条件を把握できない。

次タスク抽出の実効性を回復するため、`tasks:next` の絞り込みと `blocked` 理由の管理・表示を整備する。

## 完了条件

- [x] `meta.yaml` の既知フィールド（または `setMeta.mjs` / `checkTasks.mjs` が検証する正式フィールド）として任意の `blocked_reason`（文字列または `null`）を扱えるようにし、`status` が `blocked` 以外の状態へ移った際に未指定なら自動で `null` へ戻す（または非 `blocked` 時の残存を `checkTasks.mjs` で検出する）。
- [x] `scripts/tasks/nextTasks.mjs` の `BLOCKED` 表示および `--json` 出力に `blocked_reason` を含め、何を待っているかを1行で確認できるようにする。
- [x] `scripts/tasks/nextTasks.mjs` に `--category=<category>`（カンマ区切り複数指定または単一指定）を追加し、指定カテゴリのタスクだけを対象に `READY` / `WAITING` / `BLOCKED` と推奨1件を表示できるようにする。
- [x] 特定の実機環境を要する `task-260712171317-capture-m1-macbook-air-motion-validation-suite`（および既存の `blocked` タスク2件のうち理由が明確なもの）の状態と `blocked_reason` を整理し、通常のソフトウェア開発環境で `npm run tasks:next` が即着手可能なタスクを推奨することを確認する。
- [x] [タスク管理文書](../../README.md) の `meta.yaml`・状態・スクリプト説明を更新し、単体テストを追加する。

## 変更範囲

- 対象: `scripts/tasks/lib.mjs`、`scripts/tasks/setMeta.mjs`、`scripts/tasks/checkTasks.mjs`、`scripts/tasks/nextTasks.mjs`、`scripts/tasks/__tests__/nextTasks.test.mjs`、`tasks/README.md`、対象タスクの `meta.yaml` と該当カテゴリの `index.md`。
- 非対象: 過去の完了済み700件超の `meta.yaml` への一括フィールド追加マイグレーション（`readMeta` で省略時 `null` として互換読み込みし、`checkTasks.mjs` でも省略または `null` を許容することで既存タスクの無用な書き換えを避ける）。

## 設計判断

- 既存の734タスクの `meta.yaml` を一括変更するノイズを避けるため、`blocked_reason` は `status: "blocked"` のときだけ出力または任意キーとして許容し、`status` が `open` や `done` に戻ったときは自動で消去（または `null` 化）する設計とする。

## 確認方法

- `npm run tasks:test`、`npm run tasks:check`、`npm run tasks:next`、`npm run tasks:next -- --category=task-management` を実行し、推奨結果と表示を確認する。
- `npm run tasks:index`、`npm run tasks:index:check`、および変更ファイルの整形確認を実行する。

## 確認結果

- `npm run tasks:set` で `task-260712171317-capture-m1-macbook-air-motion-validation-suite` を `status=blocked` に更新し、既存の `blocked` タスク2件と合わせて `blocked_reason` を記録した。
- `npm run tasks:next` と `npm run tasks:next -- --category=task-management` で即着手可能なタスクが推奨され、`BLOCKED` 一覧に停止理由が表示されることを確認した。
- `npm run tasks:test`、`npm run tasks:index`、`npm run tasks:index:check`、`npm run tasks:check`、変更 Markdown の Prettier 検査がすべて通過した。
