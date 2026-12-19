# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 10 件 / blocked 3 件）

### open（未完） — 10 件

| カテゴリ                                            | タスク                                                                                                                                | タイトル                                                                                     | 依存状況                                                                                                          |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [backend](./backend/index.md)                       | [task-261214021435-analyzer-real-dialogue-quality](./backend/task-261214021435-analyzer-real-dialogue-quality/task.md)                | 実会話分布と標準前処理対照を含む品質・聴取比較をやり直す                                     | 解決済み（着手可）                                                                                                |
| [backend](./backend/index.md)                       | [task-261214021440-analyzer-adoption-reassessment](./backend/task-261214021440-analyzer-adoption-reassessment/task.md)                | システム全体の品質とコストに基づき日本語解析とMecariの採用方針を再判断する                   | `task-261214021435-analyzer-real-dialogue-quality` (open)                                                         |
| [realtime-translate](./realtime-translate/index.md) | [task-261219230358-translator-service-skeleton](./realtime-translate/task-261219230358-translator-service-skeleton/task.md)           | speech-translator サービスの骨格・WebSocket契約・疑似エンジンを実装する                      | 解決済み（着手可）                                                                                                |
| [realtime-translate](./realtime-translate/index.md) | [task-261219230403-translator-livoice-cuda-engine](./realtime-translate/task-261219230403-translator-livoice-cuda-engine/task.md)     | speech-translator に LIVoice-Simul-4B（CUDA）エンジンと声色参照機能を実装する                | `task-261219230358-translator-service-skeleton` (open)                                                            |
| [realtime-translate](./realtime-translate/index.md) | [task-261219230408-sincro-rtc-translate-bridge](./realtime-translate/task-261219230408-sincro-rtc-translate-bridge/task.md)           | sincro-rtc に translate モードのセッション経路と音声・テロップ同期出力を実装する             | `task-261219230358-translator-service-skeleton` (open)                                                            |
| [realtime-translate](./realtime-translate/index.md) | [task-261219230414-frontend-audio-lipsync](./realtime-translate/task-261219230414-frontend-audio-lipsync/task.md)                     | 受信音声トラック駆動のリアルタイム口形同期（wLipSync）をキャラクター層へ追加する             | 解決済み（着手可）                                                                                                |
| [realtime-translate](./realtime-translate/index.md) | [task-261219230419-frontend-translate-voice-and-rtc](./realtime-translate/task-261219230419-frontend-translate-voice-and-rtc/task.md) | フロントエンドに声色見本生成・プリセット音声と translate RTC契約を実装する                   | 解決済み（着手可）                                                                                                |
| [realtime-translate](./realtime-translate/index.md) | [task-261219230428-frontend-translate-ui-and-telop](./realtime-translate/task-261219230428-frontend-translate-ui-and-telop/task.md)   | トップページ・設定UI・翻訳テロップ表示に translate 体験を追加する                            | `task-261219230414-frontend-audio-lipsync` (open), `task-261219230419-frontend-translate-voice-and-rtc` (open)    |
| [realtime-translate](./realtime-translate/index.md) | [task-261219230434-compose-translate-profile](./realtime-translate/task-261219230434-compose-translate-profile/task.md)               | speech-translator の Dockerfile・Compose translate プロファイルとモデル配置手順を整備する    | `task-261219230403-translator-livoice-cuda-engine` (open), `task-261219230408-sincro-rtc-translate-bridge` (open) |
| [realtime-translate](./realtime-translate/index.md) | [task-261219230441-translate-e2e-verification](./realtime-translate/task-261219230441-translate-e2e-verification/task.md)             | translate モードの結合検証（疑似エンジンおよび実モデルによる翻訳・声色・テロップ・口形確認） | `task-261219230428-frontend-translate-ui-and-telop` (open), `task-261219230434-compose-translate-profile` (open)  |

### blocked（停止中） — 3 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                              | 停止理由・依存                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得            | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち        |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する              | 利用許可済みの日本語実音声録音と事前注釈の準備待ち           |

## カテゴリ別集計（全 26 カテゴリ / 全 891 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 2    | 0      | 57   | 59   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 7    | 7    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 1      | 140  | 142  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 12   | 12   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 47   | 47   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 32   | 32   |
| [frontend](./frontend/index.md)                                             | 0    | 0      | 125  | 126  |
| [frontend-coding-standards](./frontend-coding-standards/index.md)           | 0    | 0      | 13   | 13   |
| [frontend-directory-restructure](./frontend-directory-restructure/index.md) | 0    | 0      | 26   | 26   |
| [frontend-maintenance](./frontend-maintenance/index.md)                     | 0    | 0      | 70   | 70   |
| [frontend-tooling](./frontend-tooling/index.md)                             | 0    | 0      | 6    | 6    |
| [frontend-ui-guidance](./frontend-ui-guidance/index.md)                     | 0    | 0      | 62   | 62   |
| [infrastructure](./infrastructure/index.md)                                 | 0    | 0      | 58   | 58   |
| [media-device-selection](./media-device-selection/index.md)                 | 0    | 0      | 8    | 8    |
| [multimodal-asr](./multimodal-asr/index.md)                                 | 0    | 0      | 26   | 34   |
| [performance](./performance/index.md)                                       | 0    | 2      | 11   | 13   |
| [proper-noun-biasing](./proper-noun-biasing/index.md)                       | 0    | 0      | 10   | 10   |
| [python-tooling](./python-tooling/index.md)                                 | 0    | 0      | 2    | 2    |
| [realtime-translate](./realtime-translate/index.md)                         | 8    | 0      | 1    | 9    |
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 9    | 9    |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 0    | 0      | 70   | 76   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 46   | 46   |

<!-- AUTOGEN:tasks END -->
