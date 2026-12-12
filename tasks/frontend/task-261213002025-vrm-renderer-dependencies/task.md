# VRM描画の依存関係を更新して新材質の読み込みを確認する

## 目的

Three.js r187とthree-vrm 3.5.5では`@pixiv/three-vrm/nodes`が`transformedNormalView`の読み込みに失敗する。全VRM画面を`WebGPURenderer`と`MToonNodeMaterial`へ統一し、一定の画質を保ったパフォーマンス改善へつなげるため、最初に依存関係だけを整える。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。

## 全体の作業順

全VRM画面で`WebGPURenderer`と`MToonNodeMaterial`を使い、通常画面と動作検証画面はWebGPUを優先（未対応環境は同描画器のWebGL 2へ自動移行）、Looking Glassを起動できる2ページとOBSは初回から`forceWebGL: true`に固定する。あわせて性能計測・移行前基準値の取得、重複計算の削減、解像度上限・非表示時停止、負荷連動の品質制御を進める。以下は別々のタスクであり、本件の完了条件には含めない。

| 段階                           | 担当するタスク                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 最初に並行して着手             | 本件（依存更新）、[VRM描画の性能計測と移行前基準値を整える](../task-261213004347-vrm-render-metrics-baseline/task.md)                                                                                                                                                                                                                                                                                                                                            |
| 基準値後に描画器と独立して着手 | [動作計算と360度照明の重複処理を削減する](../task-261213004353-vrm-motion-update-dedup/task.md)                                                                                                                                                                                                                                                                                                                                                                  |
| 依存更新後に並行して着手       | [WebGPURendererの初期化と描画方式の選択を共通化する](../task-261213002025-vrm-renderer-backend/task.md)、[VRMの読み込みと顔の陰影をMToonNodeMaterialに対応させる](../task-261213002025-vrm-node-material/task.md)                                                                                                                                                                                                                                                |
| 個別機能の準備                 | [新しいVRM材質で透過の顔アイコンを撮影する](../task-261213002026-vrm-node-portrait/task.md)、[新しい描画器で上半身の落ち影と室内照明を維持する](../task-261213002026-vrm-node-shadows/task.md)                                                                                                                                                                                                                                                                   |
| 起動とXRの準備                 | [描画器の非同期初期化とVRMの開始・再試行を整合させる](../task-261213002026-vrm-scene-async-start/task.md)、[Looking GlassのセッションだけでXRWebGLLayerを選ぶ処理を検証する](../task-261213002026-vrm-xr-base-layer/task.md)                                                                                                                                                                                                                                     |
| 画面ごとの接続                 | [通常画面とOBSをWebGPURendererへ移行する](../task-261213002027-vrm-webgpu-main/task.md)、[動作検証画面を新しい描画器に移し再生時刻を維持する](../task-261213002027-vrm-webgpu-motion-debug/task.md)、[Looking Glassと360度動画をWebGL 2固定の新しい描画器に移行する](../task-261213002027-vrm-webgpu-xr/task.md)                                                                                                                                                 |
| 移行後の整理・復旧・品質制御   | [全VRM画面の移行後に旧描画器の分岐を撤去する](../task-261213002038-vrm-renderer-unification/task.md)、[描画デバイス喪失後のVRM表示の復旧と再試行を整える](../task-261213002053-vrm-renderer-loss-recovery/task.md)、[3D描画の内部解像度上限と非表示時の更新停止を導入する](../task-261213004354-vrm-render-resolution-and-idle/task.md)、[輪郭線・落ち影・解像度の品質制御で画質と描画性能を両立する](../task-261213004402-vrm-adaptive-quality-control/task.md) |
| 対応画面の移行後に個別に実施   | [実機のWebGPUとWebGL 2で通常画面の画質と追従性を比較する](../task-261213002027-vrm-webgpu-device/task.md)、[Looking Glass実機で専用画面と360度動画の立体表示を確認する](../task-261213002028-vrm-webgpu-lkg-device/task.md)、[OBSのブラウザーソースで透過描画と再開を確認する](../task-261213002028-vrm-webgpu-obs/task.md)                                                                                                                                      |

着手条件は各タスクの `depends_on` に従う。実機確認待ちでも、ほかの画面や共通処理の実装は進められる。

## 変更範囲と判断

[フロントエンドの依存定義](../../../sincromisor-frontend/package.json)と[ルートの固定ファイル](../../../package-lock.json)を対象にする。2026年12月13日にnpmで確認した安定版は`three`と`@types/three`が0.187.0、`@pixiv/three-vrm`が3.6.1、`@lookingglass/webxr`が0.6.0、間接依存の`@lookingglass/webxr-polyfill`が0.1.1。現行からの主な差は[three-vrm 3.6.1](https://github.com/pixiv/three-vrm/releases/tag/v3.6.1)である。

実装時に再度安定版と互換性を確認し、動作する最新の組み合わせに更新する。既に最新のものや無関係な依存は変更せず、間接依存を理由なく直接依存にしない。ページの描画方式はまだ変えない。

## 完了条件

- [x] ルートの`npm ci`で再現でき、実際に解決されたThree.jsと型の版が対応する。採用版と、最新版を採れない場合は互換性上の理由を記録する。
- [x] `three/webgpu`と`@pixiv/three-vrm/nodes`の読み込みと型検査に成功し、標準材質を使う現行経路も動作する。

## 確認方法

ルートで依存導入後、両モジュールの実読み込み、フロントエンドの本番ビルドと既存の[モデル交換試験](../../../sincromisor-frontend/src/character/vrmCharacter/__tests__/vrmCharacterReplacement.test.ts)を確認する。ネイティブGPUやLooking Glass実機は不要。

## 確認結果

- 採用版（すべて2026年12月13日時点の最新安定版で互換性制約なし）
    - `three`: `0.187.0`
    - `@types/three`: `0.187.0`（Three.js本体と一致）
    - `@pixiv/three-vrm`: `3.6.1`（`^3.5.5` から `^3.6.1` へ更新）
    - `@lookingglass/webxr`: `0.6.0`（間接依存 `@lookingglass/webxr-polyfill`: `0.1.1`）
- Node.js 26.12.1 / npm 11.21.1 でルートの `npm install`・`npm ci` を実行し再現を確認した。
- ESMでの実読み込み（`three/webgpu` の `WebGPURenderer`、`@pixiv/three-vrm/nodes` の `MToonNodeMaterial`）および `tsconfig.modern.json` 継承での型検査を通過した。
- `npm run build`（型検査・Vite本番ビルド）および `vrmCharacterReplacement.test.ts`（8件）を通過した。
