# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 9 件 / blocked 3 件）

### open（未完） — 9 件

| カテゴリ                                      | タスク                                                                                                                                     | タイトル                                            | 依存状況                                                                                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [multimodal-asr](./multimodal-asr/index.md)   | [task-261123214536-cpu-recognizer](./multimodal-asr/task-261123214536-cpu-recognizer/task.md)                                              | CPU認識器を接続し確定字幕と録音を保存する           | `task-261124002927-asr-llm-recovery` (open)                                                                                                                                              |
| [multimodal-asr](./multimodal-asr/index.md)   | [task-261123214537-recognizer-layouts](./multimodal-asr/task-261123214537-recognizer-layouts/task.md)                                      | 配置に応じて認識器の起動・監視・接続先をそろえる    | `task-261123214536-cpu-recognizer` (open)                                                                                                                                                |
| [multimodal-asr](./multimodal-asr/index.md)   | [task-261123214539-select-chat-input](./multimodal-asr/task-261123214539-select-chat-input/task.md)                                        | 実測からチャットの構成を選び切り戻しを確かめる      | `task-261123214539-text-baseline` (open), `task-261124002927-asr-llm-recovery` (open), `task-261126011808-gemma-multimodal-comparison` (open), `task-261124002926-asr-llm-memory` (open) |
| [multimodal-asr](./multimodal-asr/index.md)   | [task-261123214539-text-baseline](./multimodal-asr/task-261123214539-text-baseline/task.md)                                                | 選んだ認識器と後段モデルを実ブラウザーで確認する    | `task-261124002927-asr-llm-recovery` (open)                                                                                                                                              |
| [multimodal-asr](./multimodal-asr/index.md)   | [task-261124002926-asr-llm-memory](./multimodal-asr/task-261124002926-asr-llm-memory/task.md)                                              | 認識器と後段モデルが同じ機材で動く条件を測る        | 解決済み（着手可）                                                                                                                                                                       |
| [multimodal-asr](./multimodal-asr/index.md)   | [task-261124002927-asr-llm-recovery](./multimodal-asr/task-261124002927-asr-llm-recovery/task.md)                                          | 同じ認識文で後段モデルの意図理解と聞き返しを比べる  | `task-261124002926-asr-llm-memory` (open), `task-261126011808-gemma-multimodal-comparison` (open)                                                                                        |
| [multimodal-asr](./multimodal-asr/index.md)   | [task-261126011808-gemma-multimodal-comparison](./multimodal-asr/task-261126011808-gemma-multimodal-comparison/task.md)                    | Gemmaの転写と音声直接返答を共有構成も含めて比較する | `task-261124002926-asr-llm-memory` (open)                                                                                                                                                |
| [task-management](./task-management/index.md) | [task-261126230739-split-task-readme-reference-sections](./task-management/task-261126230739-split-task-readme-reference-sections/task.md) | タスク管理READMEの詳細規定を分割し参照負荷を下げる  | なし（着手可）                                                                                                                                                                           |
| [task-management](./task-management/index.md) | [task-261126230739-streamline-normal-task-completion](./task-management/task-261126230739-streamline-normal-task-completion/task.md)       | 通常変更のタスク完了準備を単一コマンドにまとめる    | 解決済み（着手可）                                                                                                                                                                       |

### blocked（停止中） — 3 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                              | 停止理由・依存                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得            | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち        |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する              | 利用許可済みの日本語実音声録音と事前注釈の準備待ち           |

## カテゴリ別集計（全 25 カテゴリ / 全 744 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 0    | 0      | 41   | 41   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 6    | 6    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 1      | 132  | 134  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 10   | 10   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 9    | 9    |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 44   | 44   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 19   | 19   |
| [frontend](./frontend/index.md)                                             | 0    | 0      | 59   | 59   |
| [frontend-coding-standards](./frontend-coding-standards/index.md)           | 0    | 0      | 13   | 13   |
| [frontend-directory-restructure](./frontend-directory-restructure/index.md) | 0    | 0      | 26   | 26   |
| [frontend-maintenance](./frontend-maintenance/index.md)                     | 0    | 0      | 69   | 69   |
| [frontend-tooling](./frontend-tooling/index.md)                             | 0    | 0      | 6    | 6    |
| [frontend-ui-guidance](./frontend-ui-guidance/index.md)                     | 0    | 0      | 62   | 62   |
| [infrastructure](./infrastructure/index.md)                                 | 0    | 0      | 55   | 55   |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 7    | 0      | 9    | 24   |
| [performance](./performance/index.md)                                       | 0    | 2      | 11   | 13   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 9    | 9    |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 9    | 9    |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 0    | 0      | 65   | 71   |
| [task-management](./task-management/index.md)                               | 2    | 0      | 39   | 41   |

<!-- AUTOGEN:tasks END -->
