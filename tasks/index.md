# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 6 件 / blocked 3 件）

### open（未完） — 6 件

| カテゴリ                        | タスク                                                                                                              | タイトル                                          | 依存状況       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------- |
| [frontend](./frontend/index.md) | [task-261205230142-cancel-pending-looking-glass](./frontend/task-261205230142-cancel-pending-looking-glass/task.md) | 開始待ちのLooking Glass表示を停止できるようにする | なし（着手可） |
| [frontend](./frontend/index.md) | [task-261205230142-recover-ended-microphone](./frontend/task-261205230142-recover-ended-microphone/task.md)         | 使用中に終了したマイクを再試行できるようにする    | なし（着手可） |
| [frontend](./frontend/index.md) | [task-261205230142-rtc-config-retry](./frontend/task-261205230142-rtc-config-retry/task.md)                         | RTC設定の取得失敗を表示して再試行可能にする       | なし（着手可） |
| [frontend](./frontend/index.md) | [task-261205230142-stop-pending-rtc](./frontend/task-261205230142-stop-pending-rtc/task.md)                         | マイク取得待ちに停止したRTC接続の開始を防ぐ       | なし（着手可） |
| [frontend](./frontend/index.md) | [task-261205230143-cancel-pending-motion-camera](./frontend/task-261205230143-cancel-pending-motion-camera/task.md) | 動作診断のカメラ取得待ちと入力切り替えを取り消す  | なし（着手可） |
| [frontend](./frontend/index.md) | [task-261205230143-scope-telop-session](./frontend/task-261205230143-scope-telop-session/task.md)                   | 新しいRTCセッションのテロップを別の発話として扱う | なし（着手可） |

### blocked（停止中） — 3 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                              | 停止理由・依存                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得            | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち        |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する              | 利用許可済みの日本語実音声録音と事前注釈の準備待ち           |

## カテゴリ別集計（全 25 カテゴリ / 全 769 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 0    | 0      | 41   | 41   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 6    | 6    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 1      | 132  | 134  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 10   | 10   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 44   | 44   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 19   | 19   |
| [frontend](./frontend/index.md)                                             | 6    | 0      | 59   | 65   |
| [frontend-coding-standards](./frontend-coding-standards/index.md)           | 0    | 0      | 13   | 13   |
| [frontend-directory-restructure](./frontend-directory-restructure/index.md) | 0    | 0      | 26   | 26   |
| [frontend-maintenance](./frontend-maintenance/index.md)                     | 0    | 0      | 69   | 69   |
| [frontend-tooling](./frontend-tooling/index.md)                             | 0    | 0      | 6    | 6    |
| [frontend-ui-guidance](./frontend-ui-guidance/index.md)                     | 0    | 0      | 62   | 62   |
| [infrastructure](./infrastructure/index.md)                                 | 0    | 0      | 56   | 56   |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 0    | 0      | 25   | 33   |
| [performance](./performance/index.md)                                       | 0    | 2      | 11   | 13   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 10   | 10   |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 9    | 9    |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 0    | 0      | 70   | 76   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 43   | 43   |

<!-- AUTOGEN:tasks END -->
