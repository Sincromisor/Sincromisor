# 描画デバイス喪失後のVRM表示の復旧と再試行を整える

## 目的

描画器の初期化失敗と、表示開始後に起きるデバイス喪失は復旧方法が異なる。移行後も利用者がVRM表示を復帰できるようにする。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。前提となる作業は[全VRM画面の移行後に旧描画器の分岐を撤去する](../task-261213002038-vrm-renderer-unification/task.md)。

## 変更範囲と判断

[シーン](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)で実際の描画方式に応じた喪失通知を扱う。採用版の復旧機能を確認し、不足する場合だけ描画器を再準備する。モデル選択・開始取消しは[アプリ](../../../documents/design/frontend/app-shell.md)、通常のWebXR終了は標準VRのセッション所有者、Looking Glassの終了は[XR制御](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassXrController.ts)が引き続き所有する。

[診断の既存語彙](../../../sincromisor-frontend/src/shared/logging/browserDiagnostics.ts)を使い、WebGLとWebGPUを誤記しない。通信形式を広げない。復帰方法を[キャラクター設計](../../../documents/design/frontend/character/overview.md)に記す。

## 完了条件

- [x] 通常の破棄を喪失と誤認せず、喪失した描画器を使い続けない。復旧できる場合は選択したモデル・設定で表示に戻す。復旧できない場合は理由と再試行方法を示し、体験が稼働中でも描画だけを再試行できる。
- [x] 終了済み・交換済みの資源からの後着通知で現在の表示を変更しない。操作や描画予約、機器取得を重複させない。XRは終了処理を経てプレビューに戻し、没入表示の再開は利用者の明示操作に限る。
- [x] 喪失と復帰の診断を状態変化時に記録し、実際の復旧前に成功扱いしない。

## 確認方法

通知を制御する試験で喪失、再準備中の取消し、失敗後の再試行、古い通知を確認する。WebGL 2経路は利用可能なら`WEBGL_lose_context`で実際に停止と復帰を確認する。WebGPUの模擬通知と実機での確認結果を区別する。

## 実施結果

- `vrmRendererLossRecovery.ts` と `vrmSceneFrameExecution.ts` を追加し、`VRMScene` で `WebGPURenderer.onDeviceLost` を世代管理付きで監視するようにした。意図的 `dispose()`・`reason: "destroyed"`・旧世代描画器からの後着通知を除外し、喪失直後に旧描画器の参照と描画ループを同期停止する。
- 喪失時は既存の端末診断語彙（WebGL 2 は `webgl`、WebGPU は `render`）で `lost` を記録し、XR セッションがあれば `LookingGlassXRController.stopAndVerifyEnded()` または標準 WebXR の `session.end()` で終了を確認してから描画器を再構築する。再構築後は `VrmIndoorSceneEffects.attachRenderer()` で旧影設定を元値へ戻してから新制御を付け替え、カメラ操作・サイズ・描画ループ・プレビュー初回描画を再開した後でのみ `restored` を記録する（没入 XR は自動再開しない）。
- 自動復旧に失敗した場合は `restored` を記録せず理由と再試行案内をダイアログ状態へ表示し、`SincroAppStartHooks.retryRender`・`SincroAppLifecycleController.start()`・`SincroVRMInitializer.retryActiveSceneRenderer()` を通じて体験稼働中のまま描画器だけを再試行できる経路を接続した。`documents/design/frontend/character/overview.md` を同期し、Codex (`gpt-6.2-sol`) レビューの全指摘を反映した。
- 単体試験 17 ファイル（61/61 PASS、`vrmRendererLossRecovery.test.ts` の WebGL 2 模擬通知・WebGPU 模擬通知・意図的破棄・再構築中キャンセル・稼働中描画再試行を含む）、`tasks:check:frontend-structure`、`npm --prefix sincromisor-frontend run build` を通過した。
- Chrome 159 の `/simple-vrm/?talkMode=chat`（WebGL 2 実経路）で `WEBGL_lose_context.loseContext()` を発火し、新キャンバス 1 枚への差し替えと同一 VRM（`drawCalls: 17`・`triangles: 67477`）での描画再開をエラー 0 件で確認した（注: WebGPU 側は実機未接続のため単体試験での模擬通知のみ確認、実機 WebGPU 確認は別タスク `task-261213002027-vrm-webgpu-device` 側の実機環境に依存）。
