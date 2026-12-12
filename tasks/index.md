# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 9 件 / blocked 3 件）

### open（未完） — 9 件

| カテゴリ                                                      | タスク                                                                                                                             | タイトル                                                       | 依存状況       |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------- |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-261212133344-verify-chat-mouth-continuity](./character-sincro-motion/task-261212133344-verify-chat-mouth-continuity/task.md) | 会話中の口の動きをテロップ受信から描画まで通して検証する       | なし（着手可） |
| [failure-diagnostics](./failure-diagnostics/index.md)         | [task-261212132058-avoid-stale-delivery-errors](./failure-diagnostics/task-261212132058-avoid-stale-delivery-errors/task.md)       | ログ配送の復旧後に過去のエラーで再試行中と誤判定しない         | なし（着手可） |
| [frontend](./frontend/index.md)                               | [task-261212131754-recover-rapid-mic-switch](./frontend/task-261212131754-recover-rapid-mic-switch/task.md)                        | マイクの連続切替で送信音声を失ったときに復旧できるようにする   | なし（着手可） |
| [frontend](./frontend/index.md)                               | [task-261212131754-restore-window-scene-storage](./frontend/task-261212131754-restore-window-scene-storage/task.md)                | 個人用の窓辺背景を保存後も一覧表示し復元できるようにする       | なし（着手可） |
| [frontend](./frontend/index.md)                               | [task-261212131755-blend-overlapping-window-phases](./frontend/task-261212131755-blend-overlapping-window-phases/task.md)          | 窓辺の時間帯が重なる場合の画像選択と合成の上限を明記する       | なし（着手可） |
| [frontend](./frontend/index.md)                               | [task-261212131755-reset-character-speech-session](./frontend/task-261212131755-reset-character-speech-session/task.md)            | RTCセッションの切替時にキャラクターの口形と表情を解除する      | なし（着手可） |
| [frontend](./frontend/index.md)                               | [task-261212132057-refresh-rtc-replacement-config](./frontend/task-261212132057-refresh-rtc-replacement-config/task.md)            | RTCセッションを置き換える前に接続設定と会話モードを再確認する  | なし（着手可） |
| [multimodal-asr](./multimodal-asr/index.md)                   | [task-261212131756-document-asr-score-by-model](./multimodal-asr/task-261212131756-document-asr-score-by-model/task.md)            | 音声認識スコアの欠測条件をモデル別に通信契約へ反映する         | なし（着手可） |
| [task-management](./task-management/index.md)                 | [task-261212131755-check-artifacts-task-wide](./task-management/task-261212131755-check-artifacts-task-wide/task.md)               | タスク直下や確認用ディレクトリでも公開対象外の成果物を検出する | なし（着手可） |

### blocked（停止中） — 3 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                              | 停止理由・依存                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得            | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち        |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する              | 利用許可済みの日本語実音声録音と事前注釈の準備待ち           |

## カテゴリ別集計（全 25 カテゴリ / 全 839 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 0    | 0      | 41   | 41   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 6    | 6    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 1    | 1      | 139  | 142  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 12   | 12   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 45   | 45   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 1    | 0      | 31   | 32   |
| [frontend](./frontend/index.md)                                             | 5    | 0      | 100  | 106  |
| [frontend-coding-standards](./frontend-coding-standards/index.md)           | 0    | 0      | 13   | 13   |
| [frontend-directory-restructure](./frontend-directory-restructure/index.md) | 0    | 0      | 26   | 26   |
| [frontend-maintenance](./frontend-maintenance/index.md)                     | 0    | 0      | 70   | 70   |
| [frontend-tooling](./frontend-tooling/index.md)                             | 0    | 0      | 6    | 6    |
| [frontend-ui-guidance](./frontend-ui-guidance/index.md)                     | 0    | 0      | 62   | 62   |
| [infrastructure](./infrastructure/index.md)                                 | 0    | 0      | 58   | 58   |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 1    | 0      | 25   | 34   |
| [performance](./performance/index.md)                                       | 0    | 2      | 11   | 13   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 10   | 10   |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 9    | 9    |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 0    | 0      | 70   | 76   |
| [task-management](./task-management/index.md)                               | 1    | 0      | 43   | 44   |

<!-- AUTOGEN:tasks END -->
