# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 5 件 / blocked 0 件）

### open（未完） — 5 件

| カテゴリ                                    | タスク                                                                                                                      | タイトル                                                            | 依存状況                                                                                                       |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [backend](./backend/index.md)               | [task-270102182922-agent-server-external-llm-auth](./backend/task-270102182922-agent-server-external-llm-auth/task.md)      | AgentServerに外部OpenAI互換LLMの認証キーと接続検証を追加する        | なし（着手可）                                                                                                 |
| [infrastructure](./infrastructure/index.md) | [task-270102182927-compose-llm-engine-separation](./infrastructure/task-270102182927-compose-llm-engine-separation/task.md) | LLM推論エンジンをSINCRO_LLM_ENGINEで同梱llamaと外部APIに分離する    | `task-270102182922-agent-server-external-llm-auth` (open)                                                      |
| [infrastructure](./infrastructure/index.md) | [task-270102182936-chat-lite-profile](./infrastructure/task-270102182936-chat-lite-profile/task.md)                         | 2GB VPS向けにsincroとchatを併用する軽量構成chat-liteを提供する      | `task-270102182922-recognizer-layout-cpu-all` (open), `task-270102182927-compose-llm-engine-separation` (open) |
| [performance](./performance/index.md)       | [task-270102182941-chat-lite-validation](./performance/task-270102182941-chat-lite-validation/task.md)                      | 2vCPU・2GB相当でchat-liteの会話とシンクロの往復・資源消費を確認する | `task-270102182936-chat-lite-profile` (open)                                                                   |
| [sincro-rtc](./sincro-rtc/index.md)         | [task-270102182922-recognizer-layout-cpu-all](./sincro-rtc/task-270102182922-recognizer-layout-cpu-all/task.md)             | CPU認識器でchatとsincroを併用するcpu-allレイアウトを追加する        | なし（着手可）                                                                                                 |

## カテゴリ別集計（全 26 カテゴリ / 全 1046 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 1    | 0      | 98   | 101  |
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
| [infrastructure](./infrastructure/index.md)                                 | 2    | 0      | 92   | 95   |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 0    | 0      | 26   | 34   |
| [performance](./performance/index.md)                                       | 1    | 0      | 14   | 18   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 10   | 10   |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [realtime-translate](./realtime-translate/index.md)                         | 0    | 0      | 13   | 13   |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 10   | 10   |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 1    | 0      | 88   | 95   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 49   | 49   |

<!-- AUTOGEN:tasks END -->
