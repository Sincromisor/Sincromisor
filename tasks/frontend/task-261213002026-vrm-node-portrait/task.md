# 新しいVRM材質で透過の顔アイコンを撮影する

## 目的

透過の内蔵画像を利用できない場合、現行の顔撮影は専用の`WebGLRenderer`を生成する。新材質のモデルでも、吹き出し側を向く顔アイコンを準備できるようにする。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。前提となる作業は[WebGPURendererの初期化と描画方式の選択を共通化する](../task-261213002025-vrm-renderer-backend/task.md)、[VRMの読み込みと顔の陰影をMToonNodeMaterialに対応させる](../task-261213002025-vrm-node-material/task.md)。

## 変更範囲と判断

[画像選択](../../../sincromisor-frontend/src/character/vrmCharacter/vrmPortraitImage.ts)、[撮影](../../../sincromisor-frontend/src/character/vrmCharacter/vrmFacePortrait.ts)、必要な呼び出し口だけを変更する。[アイコンと選択の契約](../../../documents/design/frontend/app-shell.md)に従い、本体の表示前に新材質に対応する描画器で撮影する。

128×128の1回限りの静止画撮影には、共通生成処理で`forceWebGL: true`（WebGL 2固定）を指定した一時`WebGPURenderer`を使う。これにより新材質をそのまま描きつつ、WebGPUデバイスの都度確保や`toBlob()`の提示タイミング差を避ける。`WebGPURenderer`には`forceContextLoss()`がないため、回収は`dispose()`で行う。移行中の既存画面でも従来の候補を扱えるようにする。

## 完了条件

- [x] 保存済み画像と透過の内蔵画像の優先順を維持する。撮影時は待機姿勢・構図を保った128×128の透過PNGを生成し、失敗時は内蔵画像、既定画像へ戻す。
- [x] 成功・失敗時に元の姿勢とモデルの所属を復元し、撮影用資源だけを解放する。モデル採用前や選択取消し後に古い画像を表示・保存しない。

## 確認方法

同梱VRMを使って撮影経路を明示的に通し、背景の透過と顔の画素、撮影後の本体描画をChromeで確認する。[既存のアイコン試験](../../../sincromisor-frontend/src/app/bootstrap/__tests__/vrmThumbnailGeneration.test.ts)と失敗時の復元を確認する。

## 確認結果

- 単体試験: `vrmFacePortrait.test.ts`（2件: `MToonNodeMaterial` モデルでの `page: "portrait"` 共通 `WebGPURenderer` 利用・成功/失敗時の姿勢と所属復元・`dispose()` 回収）および `vrmThumbnailGeneration.test.ts`（6件: 保存済み/透過内蔵画像優先順・失敗時フォールバック・取消し後の破棄）の全8件を通過。
- 静的検査・型・構造検査: Biome、`npm run typecheck`、`npm run tasks:check:frontend-structure` を通過。
- Chrome 実撮影確認（`MToonNodeMaterial` で読み込んだ同梱2モデル）:
    - `default.vrm`: 128×128 透過 PNG（四隅 alpha=0、顔不透明画素 11,287 px）、撮影後の未所属復元、本体 `WebGPURenderer` での後続描画（不透明画素 36,613 px）を確認。
    - `aoi-1.0.7.vrm`: 128×128 透過 PNG（四隅 alpha=0、顔不透明画素 8,349 px）、撮影後の未所属復元、本体 `WebGPURenderer` での後続描画（不透明画素 31,867 px）を確認。
- コメント点検: PASS
