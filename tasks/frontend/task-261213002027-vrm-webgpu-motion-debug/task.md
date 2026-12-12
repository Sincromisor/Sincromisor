# 動作検証画面を新しい描画器に移し再生時刻を維持する

## 目的

`motion-debug`は共通の初期化処理を通らずシーンを直接作る。新描画器の準備中にも再生が始まり得るため、保存時刻を維持したまま描画する。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。前提となる作業は[VRMの読み込みと顔の陰影をMToonNodeMaterialに対応させる](../task-261213002025-vrm-node-material/task.md)、[描画器の非同期初期化とVRMの開始・再試行を整合させる](../task-261213002026-vrm-scene-async-start/task.md)。

## 変更範囲と判断

[動作検証画面の描画](../../../sincromisor-frontend/src/pages/motionDebug/motionDebugSceneRuntime.ts)と[再生処理](../../../sincromisor-frontend/src/pages/motionDebug/motionDebugReplayRuntime.ts)の接続を対象にする。新描画器の自動選択と新材質を使う。比較用に動作検証画面の生成時にWebGL 2を指定できるようにし、初期化後の実際の描画方式を確認できるようにする。試験から指定できればよく、一般向けの設定は増やさない。既存ログの形式、推定器、追跡の実行頻度、通常画面の設定を変更しない。[再生の設計](../../../documents/design/frontend/character/overview.md)に初期化待ちの扱いを反映する。

## 完了条件

- [x] 描画器とモデルの準備が整ってから再生を進め、最初の有効なフレームを欠落させない。単発描画の`mediaTimeMs`を現在時刻で置き換えない。
- [x] 準備中に停止・入力切り替えを行った後に古い再生を開始しない。初期化失敗を画面で識別でき、未処理の拒否を残さない。
- [x] ライブ表示、診断通知、オーバーレイの更新を維持し、VRMの継続描画予約を重複させない。

## 確認方法

自動選択とWebGL 2指定が共通の描画器生成処理に渡ることを確かめる。初期化を遅らせた試験で明示時刻、停止、切り替えを確認し、既存の再生試験を通す。動作検証画面で合成した姿勢入力または既存の試験用入力を再生してVRMの表示と診断を確認する。

## 実施結果

- `MotionDebugSceneRuntime` を `rendererMode: "webgpu"`・`rendererPage: "motion-debug"`・`materialMode: "node"` に移行し、生成時の `forceWebGL`（未指定時は `readVrmRendererForceWebGlOverride()` / 自動選択）と `getActualBackend()`・`renderMetrics().backend`・`ready` / `isReady()` / `getSceneError()`・`dispose()`・オーバーレイ RAF 重複防止を追加した。
- `MotionDebugReplayRuntime` で `scene.isReady()` が未完了の間の `startReplay` / `stepReplay` を `scene.ready` 完了後まで先頭フレームを欠落させずに待機させ、保存済み `mediaTimeMs` をそのまま `renderOnce(mediaTimeMs)` へ渡すようにした。待機中の `stopReplay` / `clearTimer` / 入力切替で待機トークンを無効化し、古い再生の開始を抑止した。
- `MotionDebugApp` で `onSceneReady` / `onSceneError` を接続し、`motionDebugVrmStage` の `data-render-state` / `data-render-backend` と画面エラー表示へ反映した。`VRMScene.beginRenderLoop()` に継続描画ループ重複登録ガードを追加し、`documents/design/frontend/character/overview.md` を同期した。
- `motionDebugSceneWebGpu.test.ts` を含む全 13 試験ファイル（70/70 PASS）、`typecheck`、`tasks:check:frontend-structure` を通過した。Chrome 159 の `/motion-debug/` で `WebGPURenderer`（`data-engine="three.js r187 webgpu"`、`backend: "webgl2"`）の初期化完了、合成姿勢ログの読込・再生・コマ送り（`mediaTimeMs: 1000 -> 1250`）、および Phase 7 / poseRetarget 診断更新をエラー 0 件で確認した。
