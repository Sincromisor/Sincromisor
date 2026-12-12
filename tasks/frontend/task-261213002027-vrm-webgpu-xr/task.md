# Looking Glassと360度動画をWebGL 2固定の新しい描画器に移行する

## 目的

Looking Glass専用と360度動画の両ページで、プレビューから終了後まで同じ`WebGPURenderer`をWebGL 2で使う。標準のVR開始ボタンとLooking Glassの両方を維持する。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md#looking-glassとwebgpuの併用条件)を参照する。前提となる作業は[新しいVRM材質で透過の顔アイコンを撮影する](../task-261213002026-vrm-node-portrait/task.md)、[Looking GlassのセッションだけでXRWebGLLayerを選ぶ処理を検証する](../task-261213002026-vrm-xr-base-layer/task.md)、[描画器の非同期初期化とVRMの開始・再試行を整合させる](../task-261213002026-vrm-scene-async-start/task.md)、[新しい描画器で上半身の落ち影と室内照明を維持する](../task-261213002026-vrm-node-shadows/task.md)。

## 変更範囲と判断

[専用ページ](../../../sincromisor-frontend/src/app/bootstrap/sincroLookingGlassVrmInitializer.ts)、[360度ページ](../../../sincromisor-frontend/src/app/bootstrap/sincroVrm360Initializer.ts)、[専用シーン](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassVrmScene.ts)、[動画シーン](../../../sincromisor-frontend/src/character/vrm360/vrm360Scene.ts)、[360度動画のテクスチャ](../../../sincromisor-frontend/src/character/vrm360/sphereVideo.ts)に準備済みの新描画器と新材質を接続する。`SphereVideo`の`VideoTexture`に残っている旧`RGBFormat`指定は新描画器互換の形式へ整合する。

[XR制御](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassXrController.ts)がセッションの取得・終了と入力を所有し、シーンが描画予約を所有する。前提タスクで検証したレイヤー選択を使用する。標準XRの経路を巻き込むグローバルな書き換えはしない。ポリフィルの初期化前は通常のVRボタンを維持する。初期化後は `navigator.xr` が置き換わるので、VRボタンからの開始・停止もLooking Glass専用の同じ制御に集約し、未識別のセッションを作らない。標準XRへ戻す場合はページを再読み込みする。[キャラクター設計](../../../documents/design/frontend/character/overview.md)を同期する。

## 完了条件

- [x] 両ページは起動時から`forceWebGL: true`で新材質のVRMを表示し、XR開始時にキャンバスや描画器を交換しない。専用ページの視点補正と床・影、動画ページの映像（新描画器互換のテクスチャ形式を含む）と照明、設定変更の次回反映を維持する。
- [x] 初期化後に開始を受け付け、標準VR使用中のLooking Glass開始はその終了後に限る。開始中の停止、登録失敗、自然終了でも旧セッションが入力を奪わない。終了通知を待ち、プレビュー、操作、画面寸法、描画予約を復元して再開できる。
- [x] 両ページで模擬したLooking Glassの多視点描画と通常表示への復帰を確認する。実機での立体像の判定は[実機確認](../task-261213002028-vrm-webgpu-lkg-device/task.md)に分ける。

## 確認方法

[XR制御試験](../../../sincromisor-frontend/src/character/lookingGlass/__tests__/lookingGlassXrController.test.ts)と型検査を通す。実際のページ入口・描画器・ポリフィルを通し、機器情報を模擬して開始、終了、再開を確認する。動画はローカルの再生可能な素材で更新継続を見る。初期化前の標準VRボタンが専用の迂回対象外であること、初期化後は両方の入口で同一の開始・停止管理を通ることを確認する。

## 実施結果

- `SincroLookingGlassVRMInitializer` と `SincroVRM360Initializer` を `rendererMode: "webgpu"`・`rendererPage: "looking-glass-vrm" | "vrm360"`（`forceWebGL: true` 固定）・`materialMode: "node"` へ移行した。
- `LookingGlassVRMScene` と `VRM360Scene` で `onRendererReady()` 完了後に `installLookingGlassBaseLayerSelector(renderer.xr)` と `LookingGlassXRController` 接続を行い、描画器初期化前の開始受付を防ぎつつ、破棄時にイベント購読・XRセッション・360度動画資源（`SphereVideo.dispose()`）を解放するようにした。`SphereVideo` の `VideoTexture` は旧 `RGBFormat` 指定を外して既定の `RGBAFormat` とした。
- `lookingGlassVrButtonBridge.ts` と `lookingGlassPolyfillLifecycle.ts` により、ポリフィル未初期化時は標準 `VRButton` へ介入せず、ページ内でポリフィル初期化済みになった後はシーン再生成後も含めて `#VRButton` クリックを `LookingGlassXRController` へ集約し、標準 VR セッション進行中の排他および `setSession()` 待機中の自然終了レースからの描画ループ回復（`recoverRendererAfterEndedXrSession`）を実装した。
- `documents/design/frontend/character/overview.md` を同期し、Codex (`gpt-6.2-sol`) レビューの 5 指摘をすべて反映した。
- 単体試験 5 ファイル（22/22 PASS、`lookingGlassXrController.test.ts`、`lookingGlassXrBaseLayer.test.ts`、`sphereVideoLighting.test.ts`、`vrmSceneAsyncStart.test.ts`、`vrmInitialization.test.ts`）、`typecheck`、`tasks:check:frontend-structure`、`npm --prefix sincromisor-frontend run build` をすべて通過した。
- Chrome 159 で `/looking-glass-vrm/` と `/vrm360/` の双方を起動し、`data-engine="three.js r187 webgpu"`・`backend: "webgl2"`・`#VRButton` 表示・`/vrm360/` のローカル生成動画ストリームによる `VideoTexture` 更新・Looking Glass 開始→停止→`#VRButton` 経由での再開→停止（同一キャンバス維持、プレビュー描画ループ復帰、エラー 0 件）を確認した。
