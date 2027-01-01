# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 6 件 / blocked 0 件）

### open（未完） — 6 件

| カテゴリ                        | タスク                                                                                                                                                  | タイトル                                                                   | 依存状況                                                                                                                                                                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [frontend](./frontend/index.md) | [task-270101213730-naturalize-blink-eye-head-motion](./frontend/task-270101213730-naturalize-blink-eye-head-motion/task.md)                             | まばたき・視線・頭部の自然化（指数分布・目先行・多段一次遅れ）             | なし（着手可）                                                                                                                                                                                                                                                                                                                    |
| [frontend](./frontend/index.md) | [task-270101213731-refine-emotion-expression-transitions](./frontend/task-270101213731-refine-emotion-expression-transitions/task.md)                   | 表情遷移のクロスフェード・オーバーシュート・余韻の導入                     | なし（着手可）                                                                                                                                                                                                                                                                                                                    |
| [frontend](./frontend/index.md) | [task-270101213732-organic-idle-torso-leg-motion](./frontend/task-270101213732-organic-idle-torso-leg-motion/task.md)                                   | 待機・体幹・脚モーションの有機化（パーリンノイズ・位相差・重心）           | なし（着手可）                                                                                                                                                                                                                                                                                                                    |
| [frontend](./frontend/index.md) | [task-270101213734-refine-lipsync-attack-release-and-gate](./frontend/task-270101213734-refine-lipsync-attack-release-and-gate/task.md)                 | リップシンクの非対称アタック/リリースとノイズゲート・音量変調の改善        | なし（着手可）                                                                                                                                                                                                                                                                                                                    |
| [frontend](./frontend/index.md) | [task-270101213809-integrate-chat-arm-speech-gesture-composer](./frontend/task-270101213809-integrate-chat-arm-speech-gesture-composer/task.md)         | chatモード腕待機揺れ・AI発話ジェスチャーの姿勢合成統合（弧の軌道・位相差） | `task-270101213732-organic-idle-torso-leg-motion` (open)                                                                                                                                                                                                                                                                          |
| [frontend](./frontend/index.md) | [task-270101213821-stabilize-sincro-face-hysteresis-and-sync-docs](./frontend/task-270101213821-stabilize-sincro-face-hysteresis-and-sync-docs/task.md) | sincro顔表現のヒステリシス安定化・笑顔連動と動作設計文書の同期             | `task-270101213730-naturalize-blink-eye-head-motion` (open), `task-270101213731-refine-emotion-expression-transitions` (open), `task-270101213732-organic-idle-torso-leg-motion` (open), `task-270101213734-refine-lipsync-attack-release-and-gate` (open), `task-270101213809-integrate-chat-arm-speech-gesture-composer` (open) |

## カテゴリ別集計（全 26 カテゴリ / 全 1007 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 0    | 0      | 84   | 85   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 7    | 7    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 0      | 140  | 142  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 13   | 13   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 54   | 54   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 32   | 32   |
| [frontend](./frontend/index.md)                                             | 6    | 0      | 151  | 158  |
| [frontend-coding-standards](./frontend-coding-standards/index.md)           | 0    | 0      | 13   | 13   |
| [frontend-directory-restructure](./frontend-directory-restructure/index.md) | 0    | 0      | 26   | 26   |
| [frontend-maintenance](./frontend-maintenance/index.md)                     | 0    | 0      | 73   | 73   |
| [frontend-tooling](./frontend-tooling/index.md)                             | 0    | 0      | 7    | 7    |
| [frontend-ui-guidance](./frontend-ui-guidance/index.md)                     | 0    | 0      | 62   | 62   |
| [infrastructure](./infrastructure/index.md)                                 | 0    | 0      | 78   | 79   |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 0    | 0      | 26   | 34   |
| [performance](./performance/index.md)                                       | 0    | 0      | 13   | 16   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 10   | 10   |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [realtime-translate](./realtime-translate/index.md)                         | 0    | 0      | 13   | 13   |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 10   | 10   |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 0    | 0      | 84   | 90   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 49   | 49   |

<!-- AUTOGEN:tasks END -->
