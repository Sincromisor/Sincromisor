# 通常変更の検査でも非公開・大容量の検証成果物を検出する

## 背景と目的

現在、タスク配下に置かれた動画・画像・未加工の再生記録（`.ndjson` / `.jsonl`）・`artifacts/private/`・5 MiB超の成果物を拒否する機械検査は、`scripts/tasks/closeTask.mjs` にのみ実装されている。しかし、標準経路である通常変更は `tasks:close` を使わず、`tasks:set`・`tasks:index`・`tasks:check` を経て直接コミットする運用となっているため、通常変更では非公開の検証原本が `tasks/**/artifacts/` に混入しても `npm run tasks:check` を通過してしまう。

[タスク管理の公開範囲](../../README.md#公開成果物と非公開検証原本) の契約をすべての作業経路で一貫して守るため、`scripts/tasks/checkTasks.mjs` にも同じ検査を組み込む。

## 完了条件

- [x] `npm run tasks:check` が全タスク配下を走査し、`getPrivateTaskArtifactReason` に該当する非公開・未加工・5 MiB超の成果物を検出した場合に、該当パスと理由を表示して非ゼロ終了する。
- [x] タスク配下の再帰走査ロジックを `scripts/tasks/lib.mjs` で共有し、`scripts/tasks/checkTasks.mjs` と `scripts/tasks/closeTask.mjs` の判定基準が二重管理にならないようにする。
- [x] 既存の全タスクに対して `npm run tasks:check` が成功することを確認する。
- [x] 非公開拡張子、`artifacts/private/`、上限超過ファイル、および公開可能な集計ファイルを検証する単体テストを `node:test` で追加する。
- [x] [タスク管理文書](../../README.md) の成果物検査に関する記述と、[独自変更記録](../../../.agents/CUSTOMIZATIONS.md) を実装に合わせて更新する。

## 変更範囲

- 対象: `scripts/tasks/lib.mjs`、`scripts/tasks/checkTasks.mjs`、`scripts/tasks/closeTask.mjs`、`scripts/tasks/__tests__/`、`tasks/README.md`、`.agents/CUSTOMIZATIONS.md`。
- 非対象: 文章内容の機密性判定、Git履歴の書き換え、`work/private-artifacts/` 側の管理仕様の変更。

## 実装方針

- `scripts/tasks/closeTask.mjs` の `findPrivateArtifacts` を `scripts/tasks/lib.mjs` へ移動して公開し、`checkTasks.mjs` の各タスク検査ループと `closeTask.mjs` の両方から呼び出す。
- 単体テストでは一時ディレクトリと `TASKS_ROOT` 環境変数を使って実タスクから隔離し、違反ファイルの有無による終了コードとエラー出力を確認する。

## 確認方法

- 追加した単体テストを `node --test` で実行する。
- リポジトリルートで `npm run tasks:check`、`npm run tasks:index`、`npm run tasks:index:check` を実行する。
- 変更したスクリプトの構文・整形確認と、変更した Markdown の Prettier 確認を行う。

## 確認結果

- `scripts/tasks/__tests__/checkPrivateArtifacts.test.mjs` を追加し、`npm run tasks:test` で公開可能な集計ファイルの通過および非公開拡張子・`artifacts/private/`・5 MiB超ファイルの検出を確認した。
- 既存の全744タスクに対して `npm run tasks:check`、`npm run tasks:index`、`npm run tasks:index:check` が成功することを確認した。
- 変更した Markdown の Prettier 整形・確認を通過した。
