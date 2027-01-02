# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 5 件 / blocked 0 件）

### open（未完） — 5 件

| カテゴリ                                    | タスク                                                                                                                                  | タイトル                                                                     | 依存状況                                                                                                             |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| [infrastructure](./infrastructure/index.md) | [task-270102205004-sincromisor-config-core](./infrastructure/task-270102205004-sincromisor-config-core/task.md)                         | sincromisor-configのGo基盤と設定スキーマ・生成・静的検証を実装する           | 解決済み（着手可）                                                                                                   |
| [infrastructure](./infrastructure/index.md) | [task-270102205019-sincromisor-config-doctor](./infrastructure/task-270102205019-sincromisor-config-doctor/task.md)                     | sincromisor-configの起動前チェックとローカル・分散稼働診断を実装する         | `task-270102205004-sincromisor-config-core` (open)                                                                   |
| [infrastructure](./infrastructure/index.md) | [task-270102205019-sincromisor-config-wizard](./infrastructure/task-270102205019-sincromisor-config-wizard/task.md)                     | sincromisor-configの対話設定と環境自動検出・既存設定移行を実装する           | `task-270102205004-sincromisor-config-core` (open)                                                                   |
| [infrastructure](./infrastructure/index.md) | [task-270102205039-sincromisor-config-distributed-join](./infrastructure/task-270102205039-sincromisor-config-distributed-join/task.md) | sincromisor-configの分散参加フロー（親出力・子参加・共通設定同期）を実装する | `task-270102205019-sincromisor-config-wizard` (open)                                                                 |
| [infrastructure](./infrastructure/index.md) | [task-270102205051-sincromisor-config-release-and-docs](./infrastructure/task-270102205051-sincromisor-config-release-and-docs/task.md) | sincromisor-configの配布ラッパーとghリリース統合・関連文書を整備する         | `task-270102205039-sincromisor-config-distributed-join` (open), `task-270102205019-sincromisor-config-doctor` (open) |

## カテゴリ別集計（全 26 カテゴリ / 全 1053 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 0    | 0      | 99   | 101  |
| [bug](./bug/index.md)                                                       | 0    | 0      | 7    | 7    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 0      | 140  | 142  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 13   | 13   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 54   | 54   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 32   | 32   |
| [frontend](./frontend/index.md)                                             | 0    | 0      | 157  | 158  |
| [frontend-coding-standards](./frontend-coding-standards/index.md)           | 0    | 0      | 13   | 13   |
| [frontend-directory-restructure](./frontend-directory-restructure/index.md) | 0    | 0      | 26   | 26   |
| [frontend-maintenance](./frontend-maintenance/index.md)                     | 0    | 0      | 73   | 73   |
| [frontend-tooling](./frontend-tooling/index.md)                             | 0    | 0      | 7    | 7    |
| [frontend-ui-guidance](./frontend-ui-guidance/index.md)                     | 0    | 0      | 62   | 62   |
| [infrastructure](./infrastructure/index.md)                                 | 5    | 0      | 95   | 101  |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 0    | 0      | 26   | 34   |
| [performance](./performance/index.md)                                       | 0    | 0      | 15   | 18   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 10   | 10   |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [realtime-translate](./realtime-translate/index.md)                         | 0    | 0      | 13   | 13   |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 10   | 10   |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 0    | 0      | 89   | 95   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 50   | 50   |

<!-- AUTOGEN:tasks END -->
