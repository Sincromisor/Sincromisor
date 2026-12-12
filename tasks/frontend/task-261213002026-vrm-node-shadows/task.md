# 新しい描画器で上半身の落ち影と室内照明を維持する

## 目的

新材質では影を受けた部分の色が変わる可能性がある。通常画面の切り替え前に、上半身の衣服、顔、床影を同じ条件で比較し、必要な差分を吸収する。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。前提となる作業は[WebGPURendererの初期化と描画方式の選択を共通化する](../task-261213002025-vrm-renderer-backend/task.md)、[VRMの読み込みと顔の陰影をMToonNodeMaterialに対応させる](../task-261213002025-vrm-node-material/task.md)。

## 変更範囲と判断

[上半身の影](../../../sincromisor-frontend/src/character/scene/vrmUpperBodyShadows.ts)、[足元の接地影](../../../sincromisor-frontend/src/character/scene/vrmContactShadow.ts)、[照明](../../../sincromisor-frontend/src/character/scene/vrmLight.ts)、[シーン定義](../../../sincromisor-frontend/src/character/scene/conversationScenes.ts)に絞る。[上流の報告](https://github.com/pixiv/three-vrm/issues/1912)（2026年12月13日参照）を参考に、採用版で実際に生じた差に対処する。影を全廃したり他のシーンの光量を一律に変えたりしない。

## 完了条件

- [x] 新描画器と新材質で通常の室内、上半身に落ち影を付ける室内、窓辺の照明を切り替えられる。顔や透過材質を意図せず暗くせず、衣服には必要な影が出る。
- [x] モデル交換とシーン切り替えで対象メッシュの投影・受影設定を戻し、`light.shadow.dispose()`と材質更新を含めて不要になった影用の資源を安全に解放する。4成分頂点カラーを使う床影のぼかしとOBS透過の表示条件を維持する。

## 確認方法

[既存の影の試験](../../../sincromisor-frontend/src/character/scene/__tests__/vrmUpperBodyShadows.test.ts)を拡張する。ChromeのWebGL 2経路で、同じモデル・構図・照明で従来と新材質を比較し、影の有無と色、切り替えて戻した結果を記録する。実機WebGPUでの比較は[別タスク](../task-261213002027-vrm-webgpu-device/task.md)で行う。

## 確認結果

- 単体試験: `vrmUpperBodyShadows.test.ts`（2件: 既存互換・モデル交換/シーン離脱復元に加え、`WebGPURenderer` + `MToonNodeMaterial` で輪郭線/透過/顔の受影除外、影強度調整、離脱時の `light.shadow.dispose()` と強度復元を検証）および `vrmScene.test.ts`（5件）を通過。
- 静的検査・型・構造検査: Biome、`npm run typecheck`、`npm run tasks:check:frontend-structure` を通過。
- Chrome WebGL 2 経路での同条件比較（256×256、従来 `WebGLRenderer` + `MToonMaterial` vs 新 `WebGPURenderer` + `MToonNodeMaterial`）:
    - `default.vrm`: 調整前の `MToonNodeMaterial` では `room-shadow` の胸部平均 RGB 低下が `-4.6 / -3.9 / -3.3` と従来（`-1.1 / -0.8 / -0.2`）より濃く暗くなった（three-vrm #1912 相当）。`WebGPURenderer` / `MToonNodeMaterial` 経路で `light.shadow.intensity = 0.55` を適用したところ胸部低下は `-2.1 / -1.8 / -1.6` へ収束し、顔領域の意図しない暗化も抑えられた。`room-low` へ戻すと両経路とも影なし時の平均 RGB（`[214.8, 203.5, 192.1]` / `[214.9, 203.6, 192.2]`）へ完全復元された。
    - `aoi-1.0.7.vrm`: `room-low` / `room-shadow` 往復後の復元と顔・透過材質への非影響を確認。
    - 4成分頂点カラーの床影（`VrmContactShadow`）: 中心平均 alpha が `default.vrm` で 82.13 vs 82.11、`aoi-1.0.7.vrm` で 81.45 vs 81.42、外周 alpha 0.00 と新旧で一致。
- コメント点検: PASS
