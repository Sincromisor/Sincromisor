# レビュー: task-261212131755-check-artifacts-task-wide

## 判定

APPROVED

## 理由・申し送り

- 公開範囲の文書は各タスク内を検査の対象としている。三つのコマンドは同じ走査処理を使うため、配置による検査漏れを共有処理で修正し、一時タスクに合成データを置いて確認できる。[公開範囲](../../publication-boundary.md)・[共通検査](../../../scripts/tasks/lib.mjs)

## 自律補完

- `AUTO_FIX` として、各タスクディレクトリを基準に判定する。別の名前を持つ作業ツリーや `TASKS_ROOT` を使用しても検査範囲が変わらず、タスク外のテスト用固定データは引き続き公開範囲の規定に従って管理できる。[検査の単体試験](../../../scripts/tasks/__tests__/checkPrivateArtifacts.test.mjs)
