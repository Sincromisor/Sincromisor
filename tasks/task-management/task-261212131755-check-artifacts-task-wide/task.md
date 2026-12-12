# タスク直下や確認用ディレクトリでも公開対象外の成果物を検出する

## 背景

[公開範囲の規定](../../publication-boundary.md)はタスク内の検証画像・動画・未加工再生記録・5 MiB超の成果物を共通検査の対象としている。[通常変更への検査追加](../task-261126230718-check-private-task-artifacts/task.md)で走査は共通化されたが、[判定関数](../../../scripts/tasks/lib.mjs)はパスに `/artifacts/` を含まない場合に無条件で `null` を返す。

架空のタスクパスとサイズを `getPrivateTaskArtifactReason` に渡すと、タスク直下の `sample.png`、`acceptance/sample.jsonl`、5 MiBを1バイト超える `acceptance/summary.csv` はいずれも検出されず、`artifacts/sample.png` だけが検出された。

## 変更範囲と完了条件

- [ ] `tasks:check`・`tasks:done`・`tasks:close` の共通検査で、タスク内の配置にかかわらず既存の対象拡張子・圧縮形式と容量上限を適用し、該当パスと理由を示して停止する。`artifacts/private/` の扱いも維持する。
- [ ] 通常のタスク文書と公開可能な小規模集計は受け入れる。検査は各タスク内に限定し、内容の機密性判定、履歴調査や既存ファイルの削除は行わない。

## 確認方法

[検査の単体試験](../../../scripts/tasks/__tests__/checkPrivateArtifacts.test.mjs)の一時タスクに合成データだけを置き、直下と `acceptance/` の例で非ゼロ終了と理由を確認する。`npm run tasks:test` と `npm run tasks:check` で既存の動作も確認する。
