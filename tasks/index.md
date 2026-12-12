# タスク索引

全カテゴリを横断する進行中タスクとカテゴリ別件数を示す。運用手順は [タスク管理](README.md) を参照する。

<!-- AUTOGEN:tasks START — scripts/tasks/genIndex.mjs が再生成します。手で編集しないでください -->

## 進行中タスク（open 19 件 / blocked 3 件）

### open（未完） — 19 件

| カテゴリ                        | タスク                                                                                                                  | タイトル                                                        | 依存状況                                                                                                                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [frontend](./frontend/index.md) | [task-261213002025-vrm-node-material](./frontend/task-261213002025-vrm-node-material/task.md)                           | VRMの読み込みと顔の陰影をMToonNodeMaterialに対応させる          | `task-261213002025-vrm-renderer-dependencies` (open)                                                                                                                                                |
| [frontend](./frontend/index.md) | [task-261213002025-vrm-renderer-backend](./frontend/task-261213002025-vrm-renderer-backend/task.md)                     | WebGPURendererの初期化と描画方式の選択を共通化する              | `task-261213002025-vrm-renderer-dependencies` (open)                                                                                                                                                |
| [frontend](./frontend/index.md) | [task-261213002025-vrm-renderer-dependencies](./frontend/task-261213002025-vrm-renderer-dependencies/task.md)           | VRM描画の依存関係を更新して新材質の読み込みを確認する           | なし（着手可）                                                                                                                                                                                      |
| [frontend](./frontend/index.md) | [task-261213002026-vrm-node-portrait](./frontend/task-261213002026-vrm-node-portrait/task.md)                           | 新しいVRM材質で透過の顔アイコンを撮影する                       | `task-261213002025-vrm-renderer-backend` (open), `task-261213002025-vrm-node-material` (open)                                                                                                       |
| [frontend](./frontend/index.md) | [task-261213002026-vrm-node-shadows](./frontend/task-261213002026-vrm-node-shadows/task.md)                             | 新しい描画器で上半身の落ち影と室内照明を維持する                | `task-261213002025-vrm-renderer-backend` (open), `task-261213002025-vrm-node-material` (open)                                                                                                       |
| [frontend](./frontend/index.md) | [task-261213002026-vrm-scene-async-start](./frontend/task-261213002026-vrm-scene-async-start/task.md)                   | 描画器の非同期初期化とVRMの開始・再試行を整合させる             | `task-261213002025-vrm-renderer-backend` (open)                                                                                                                                                     |
| [frontend](./frontend/index.md) | [task-261213002026-vrm-xr-base-layer](./frontend/task-261213002026-vrm-xr-base-layer/task.md)                           | Looking GlassのセッションだけでXRWebGLLayerを選ぶ処理を検証する | `task-261213002025-vrm-renderer-backend` (open)                                                                                                                                                     |
| [frontend](./frontend/index.md) | [task-261213002027-vrm-webgpu-device](./frontend/task-261213002027-vrm-webgpu-device/task.md)                           | 実機のWebGPUとWebGL 2で通常画面の画質と追従性を比較する         | `task-261213002027-vrm-webgpu-main` (open), `task-261213004347-vrm-render-metrics-baseline` (open)                                                                                                  |
| [frontend](./frontend/index.md) | [task-261213002027-vrm-webgpu-main](./frontend/task-261213002027-vrm-webgpu-main/task.md)                               | 通常画面とOBSをWebGPURendererへ移行する                         | `task-261213002026-vrm-node-portrait` (open), `task-261213002026-vrm-scene-async-start` (open), `task-261213002026-vrm-node-shadows` (open), `task-261213004347-vrm-render-metrics-baseline` (open) |
| [frontend](./frontend/index.md) | [task-261213002027-vrm-webgpu-motion-debug](./frontend/task-261213002027-vrm-webgpu-motion-debug/task.md)               | 動作検証画面を新しい描画器に移し再生時刻を維持する              | `task-261213002025-vrm-node-material` (open), `task-261213002026-vrm-scene-async-start` (open)                                                                                                      |
| [frontend](./frontend/index.md) | [task-261213002027-vrm-webgpu-xr](./frontend/task-261213002027-vrm-webgpu-xr/task.md)                                   | Looking Glassと360度動画をWebGL 2固定の新しい描画器に移行する   | `task-261213002026-vrm-node-portrait` (open), `task-261213002026-vrm-xr-base-layer` (open), `task-261213002026-vrm-scene-async-start` (open), `task-261213002026-vrm-node-shadows` (open)           |
| [frontend](./frontend/index.md) | [task-261213002028-vrm-webgpu-lkg-device](./frontend/task-261213002028-vrm-webgpu-lkg-device/task.md)                   | Looking Glass実機で専用画面と360度動画の立体表示を確認する      | `task-261213002027-vrm-webgpu-xr` (open)                                                                                                                                                            |
| [frontend](./frontend/index.md) | [task-261213002028-vrm-webgpu-obs](./frontend/task-261213002028-vrm-webgpu-obs/task.md)                                 | OBSのブラウザーソースで透過描画と再開を確認する                 | `task-261213002027-vrm-webgpu-main` (open)                                                                                                                                                          |
| [frontend](./frontend/index.md) | [task-261213002038-vrm-renderer-unification](./frontend/task-261213002038-vrm-renderer-unification/task.md)             | 全VRM画面の移行後に旧描画器の分岐を撤去する                     | `task-261213002027-vrm-webgpu-main` (open), `task-261213002027-vrm-webgpu-motion-debug` (open), `task-261213002027-vrm-webgpu-xr` (open)                                                            |
| [frontend](./frontend/index.md) | [task-261213002053-vrm-renderer-loss-recovery](./frontend/task-261213002053-vrm-renderer-loss-recovery/task.md)         | 描画デバイス喪失後のVRM表示の復旧と再試行を整える               | `task-261213002038-vrm-renderer-unification` (open)                                                                                                                                                 |
| [frontend](./frontend/index.md) | [task-261213004347-vrm-render-metrics-baseline](./frontend/task-261213004347-vrm-render-metrics-baseline/task.md)       | VRM描画の性能計測と移行前基準値を整える                         | なし（着手可）                                                                                                                                                                                      |
| [frontend](./frontend/index.md) | [task-261213004353-vrm-motion-update-dedup](./frontend/task-261213004353-vrm-motion-update-dedup/task.md)               | 動作計算と360度照明の重複処理を削減する                         | `task-261213004347-vrm-render-metrics-baseline` (open)                                                                                                                                              |
| [frontend](./frontend/index.md) | [task-261213004354-vrm-render-resolution-and-idle](./frontend/task-261213004354-vrm-render-resolution-and-idle/task.md) | 3D描画の内部解像度上限と非表示時の更新停止を導入する            | `task-261213002038-vrm-renderer-unification` (open), `task-261213004347-vrm-render-metrics-baseline` (open)                                                                                         |
| [frontend](./frontend/index.md) | [task-261213004402-vrm-adaptive-quality-control](./frontend/task-261213004402-vrm-adaptive-quality-control/task.md)     | 輪郭線・落ち影・解像度の品質制御で画質と描画性能を両立する      | `task-261213004347-vrm-render-metrics-baseline` (open), `task-261213004354-vrm-render-resolution-and-idle` (open)                                                                                   |

### blocked（停止中） — 3 件

| カテゴリ                                                      | タスク                                                                                                                                                                 | タイトル                                              | 停止理由・依存                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------ |
| [character-sincro-motion](./character-sincro-motion/index.md) | [task-260712171317-capture-m1-macbook-air-motion-validation-suite](./character-sincro-motion/task-260712171317-capture-m1-macbook-air-motion-validation-suite/task.md) | M1 MacBook Airでジェスチャーの基準値を取得            | M1 MacBook Air実機の内蔵カメラによる120秒収録環境待ち        |
| [performance](./performance/index.md)                         | [task-261101110037-dialogue-endpoint-evaluation](./performance/task-261101110037-dialogue-endpoint-evaluation/task.md)                                                 | MediaPipeの入力窓と対話の発話終端の評価基準を確定する | サンプル位置を事前注釈した利用許可済み日本語実音声の準備待ち |
| [performance](./performance/index.md)                         | [task-261107202017-smart-turn-quality](./performance/task-261107202017-smart-turn-quality/task.md)                                                                     | 発話終端の実音声比較と採用基準を整備する              | 利用許可済みの日本語実音声録音と事前注釈の準備待ち           |

## カテゴリ別集計（全 25 カテゴリ / 全 860 件）

| カテゴリ                                                                    | 未完 | 停止中 | 完了 | 合計 |
| --------------------------------------------------------------------------- | ---- | ------ | ---- | ---- |
| [backend](./backend/index.md)                                               | 0    | 0      | 41   | 41   |
| [bug](./bug/index.md)                                                       | 0    | 0      | 6    | 6    |
| [character-sincro-motion](./character-sincro-motion/index.md)               | 0    | 1      | 140  | 142  |
| [dependency-security](./dependency-security/index.md)                       | 0    | 0      | 12   | 12   |
| [design-documents](./design-documents/index.md)                             | 0    | 0      | 10   | 10   |
| [docs](./docs/index.md)                                                     | 0    | 0      | 10   | 10   |
| [documentation](./documentation/index.md)                                   | 0    | 0      | 47   | 47   |
| [failure-diagnostics](./failure-diagnostics/index.md)                       | 0    | 0      | 32   | 32   |
| [frontend](./frontend/index.md)                                             | 19   | 0      | 105  | 125  |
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
