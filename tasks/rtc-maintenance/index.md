# rtc-maintenance タスク一覧

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## タスク一覧（自動生成 / 全 10 件）

### open（未完） — 1 件

| タスク                                                                                                                 | タイトル                                                               | 判定 | 依存 |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---- | ---- |
| [task-261220182403-refactor-rtc-talk-client-structure](./task-261220182403-refactor-rtc-talk-client-structure/task.md) | RTCTalkClientの引数集約・世代終了手順の共通化とICE候補送信キューの分離 | —    | —    |

### done（完了） — 9 件

| タスク                                                                                                                   | タイトル                                                  | 判定    | 依存 |
| ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- | ------- | ---- |
| [task-260906040101-deduplicate-pipeline-clients](./task-260906040101-deduplicate-pipeline-clients/task.md)               | 下流クライアントの共通処理の重複を削減する                | ✅ PASS | —    |
| [task-260906040101-remove-conversation-completion-sets](./task-260906040101-remove-conversation-completion-sets/task.md) | 会話処理の不要な完了済みID集合を削除する                  | ✅ PASS | —    |
| [task-260906040101-unify-outbound-generation](./task-260906040101-unify-outbound-generation/task.md)                     | RTC出力の世代判定を一か所へ統合する                       | ✅ PASS | —    |
| [task-260906040102-repair-startup-code-guidance](./task-260906040102-repair-startup-code-guidance/task.md)               | RTC起動処理の説明を実装の配置へ合わせる                   | ✅ PASS | —    |
| [task-261011214040-rename-rtc-integration-tests](./task-261011214040-rename-rtc-integration-tests/task.md)               | Gate3試験をRTC統合試験の名称へ整理する                    | ✅ PASS | —    |
| [task-261011214822-rtc-integration-editor-config](./task-261011214822-rtc-integration-editor-config/task.md)             | RTC統合試験の設定をVSCodeで読み込めるようにする           | ✅ PASS | —    |
| [task-261018225548-stabilize-signaling-ice-gather](./task-261018225548-stabilize-signaling-ice-gather/task.md)           | シグナリング試験のICE収集タイムアウトを調査して安定化する | ✅ PASS | —    |
| [task-261114194445-rtc-connection-health](./task-261114194445-rtc-connection-health/task.md)                             | RTC接続全体の状態を接続表示へ反映する                     | ✅ PASS | —    |
| [task-261114194445-rtc-selected-candidate-stats](./task-261114194445-rtc-selected-candidate-stats/task.md)               | RTC統計を使用中の候補ペアから取得する                     | ✅ PASS | —    |

<!-- AUTOGEN:tasks END -->
