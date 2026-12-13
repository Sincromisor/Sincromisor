# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 8 件 / blocked 6 件）

### open（未完） — 8 件

| カテゴリ                      | タスク                                                                                                     | タイトル                                                               | 依存状況                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [backend](./backend/index.md) | [task-261213154441-japanese-analyzer-mecari](./backend/task-261213154441-japanese-analyzer-mecari/task.md) | 日本語解析サービスの導入とMecariの採否を総合評価する                   | `task-261213154713-analyzer-quality` (open), `task-261213154713-analyzer-latency` (open)     |
| [backend](./backend/index.md) | [task-261213154711-mecari-runtime](./backend/task-261213154711-mecari-runtime/task.md)                     | Mecariを日本語解析サービス内で実行できるようにする                     | なし（着手可）                                                                               |
| [backend](./backend/index.md) | [task-261213154712-analyzer-compose](./backend/task-261213154712-analyzer-compose/task.md)                 | 日本語解析サービスを任意起動しConsulに登録する                         | `task-261213154712-mecari-query` (open)                                                      |
| [backend](./backend/index.md) | [task-261213154712-analyzer-voice-cache](./backend/task-261213154712-analyzer-voice-cache/task.md)         | 日本語解析の方式と版ごとに合成音声キャッシュを分ける                   | 解決済み（着手可）                                                                           |
| [backend](./backend/index.md) | [task-261213154712-analyzer-voice-client](./backend/task-261213154712-analyzer-voice-client/task.md)       | VoiceSynthesizerでクエリ取得先を切り替え障害時に直接接続へ戻す         | `task-261213154712-analyzer-compose` (open), `task-261213154712-analyzer-voice-cache` (open) |
| [backend](./backend/index.md) | [task-261213154712-mecari-query](./backend/task-261213154712-mecari-query/task.md)                         | Mecariの発音とアクセントからVOICEVOXクエリを作る                       | `task-261213154711-mecari-runtime` (open)                                                    |
| [backend](./backend/index.md) | [task-261213154713-analyzer-latency](./backend/task-261213154713-analyzer-latency/task.md)                 | 日本語解析サービスとMecariが音声応答時間と資源使用量に与える影響を測る | `task-261213154712-analyzer-voice-client` (open)                                             |
| [backend](./backend/index.md) | [task-261213154713-analyzer-quality](./backend/task-261213154713-analyzer-quality/task.md)                 | 日本語解析方式による誤読と合成音声の自然さを比較する                   | `task-261213154712-mecari-query` (open)                                                      |

### blocked（停止中） — 6 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                                   | 停止理由・依存                                                                                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得                 | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち                                                                        |
| [frontend](./frontend/index.md)                               | [task-261213002027-vrm-webgpu-device](./frontend/task-261213002027-vrm-webgpu-device/task.md)                                                                          | 実機のWebGPUとWebGL 2で通常画面の画質と追従性を比較する    | WebGPU対応GPUでnavigator.gpu.requestAdapter()がアダプターを返す実機環境が必要（本環境はソフトウェアWebGL 2へフォールバック） |
| [frontend](./frontend/index.md)                               | [task-261213002028-vrm-webgpu-lkg-device](./frontend/task-261213002028-vrm-webgpu-lkg-device/task.md)                                                                  | Looking Glass実機で専用画面と360度動画の立体表示を確認する | Looking Glass実機およびLooking Glass Bridgeが接続・稼働する環境が必要                                                        |
| [frontend](./frontend/index.md)                               | [task-261213002028-vrm-webgpu-obs](./frontend/task-261213002028-vrm-webgpu-obs/task.md)                                                                                | OBSのブラウザーソースで透過描画と再開を確認する            | OBS Studio本体が起動しローカルのブラウザーソースを読み込める環境が必要                                                       |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する      | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち                                                                 |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する                   | 利用許可済みの日本語実音声録音と事前注釈の準備待ち                                                                           |

## カテゴリ別集計（全 25 カテゴリ / 全 869 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 8    | 0      | 42   | 50   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 6    | 6    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 1      | 140  | 142  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 12   | 12   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 47   | 47   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 32   | 32   |
| [frontend](./frontend/index.md)                                             | 0    | 3      | 121  | 125  |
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
| [rtc](./rtc/index.md)                                                       | 0    | 0      | 2    | 2    |
| [rtc-maintenance](./rtc-maintenance/index.md)                               | 0    | 0      | 9    | 9    |
| [server](./server/index.md)                                                 | 0    | 0      | 2    | 2    |
| [sincro-rtc](./sincro-rtc/index.md)                                         | 0    | 0      | 70   | 76   |
| [task-management](./task-management/index.md)                               | 0    | 0      | 44   | 44   |

<!-- AUTOGEN:tasks END -->
