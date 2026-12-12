# Looking Glassと360度動画をWebGL 2固定の新しい描画器に移行する

## 目的

Looking Glass専用と360度動画の両ページで、プレビューから終了後まで同じ`WebGPURenderer`をWebGL 2で使う。標準のVR開始ボタンとLooking Glassの両方を維持する。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md#looking-glassとwebgpuの併用条件)を参照する。前提となる作業は[新しいVRM材質で透過の顔アイコンを撮影する](../task-261213002026-vrm-node-portrait/task.md)、[Looking GlassのセッションだけでXRWebGLLayerを選ぶ処理を検証する](../task-261213002026-vrm-xr-base-layer/task.md)、[描画器の非同期初期化とVRMの開始・再試行を整合させる](../task-261213002026-vrm-scene-async-start/task.md)、[新しい描画器で上半身の落ち影と室内照明を維持する](../task-261213002026-vrm-node-shadows/task.md)。

## 変更範囲と判断

[専用ページ](../../../sincromisor-frontend/src/app/bootstrap/sincroLookingGlassVrmInitializer.ts)、[360度ページ](../../../sincromisor-frontend/src/app/bootstrap/sincroVrm360Initializer.ts)、[専用シーン](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassVrmScene.ts)、[動画シーン](../../../sincromisor-frontend/src/character/vrm360/vrm360Scene.ts)、[360度動画のテクスチャ](../../../sincromisor-frontend/src/character/vrm360/sphereVideo.ts)に準備済みの新描画器と新材質を接続する。`SphereVideo`の`VideoTexture`に残っている旧`RGBFormat`指定は新描画器互換の形式へ整合する。

[XR制御](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassXrController.ts)がセッションの取得・終了と入力を所有し、シーンが描画予約を所有する。前提タスクで検証したレイヤー選択を使用する。標準XRの経路を巻き込むグローバルな書き換えはしない。ポリフィルの初期化前は通常のVRボタンを維持する。初期化後は `navigator.xr` が置き換わるので、VRボタンからの開始・停止もLooking Glass専用の同じ制御に集約し、未識別のセッションを作らない。標準XRへ戻す場合はページを再読み込みする。[キャラクター設計](../../../documents/design/frontend/character/overview.md)を同期する。

## 完了条件

- [ ] 両ページは起動時から`forceWebGL: true`で新材質のVRMを表示し、XR開始時にキャンバスや描画器を交換しない。専用ページの視点補正と床・影、動画ページの映像（新描画器互換のテクスチャ形式を含む）と照明、設定変更の次回反映を維持する。
- [ ] 初期化後に開始を受け付け、標準VR使用中のLooking Glass開始はその終了後に限る。開始中の停止、登録失敗、自然終了でも旧セッションが入力を奪わない。終了通知を待ち、プレビュー、操作、画面寸法、描画予約を復元して再開できる。
- [ ] 両ページで模擬したLooking Glassの多視点描画と通常表示への復帰を確認する。実機での立体像の判定は[実機確認](../task-261213002028-vrm-webgpu-lkg-device/task.md)に分ける。

## 確認方法

[XR制御試験](../../../sincromisor-frontend/src/character/lookingGlass/__tests__/lookingGlassXrController.test.ts)と型検査を通す。実際のページ入口・描画器・ポリフィルを通し、機器情報を模擬して開始、終了、再開を確認する。動画はローカルの再生可能な素材で更新継続を見る。初期化前の標準VRボタンが専用の迂回対象外であること、初期化後は両方の入口で同一の開始・停止管理を通ることを確認する。
