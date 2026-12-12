# 描画器の非同期初期化とVRMの開始・再試行を整合させる

## 目的

新しい描画器は初期化と描画ループ登録が非同期になる。既存のモデル準備と競合して、開始取消し後に描画や機器が動き出すことを防ぐ。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。前提となる作業は[WebGPURendererの初期化と描画方式の選択を共通化する](../task-261213002025-vrm-renderer-backend/task.md)。

## 変更範囲と判断

[VRMScene](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)が描画器、キャンバス、描画予約の寿命を持つ。[初期化処理](../../../sincromisor-frontend/src/app/bootstrap/sincroVrmInitializer.ts)は開始世代の取消しと再試行を管理し、モデルとURLの保持は[キャラクター管理](../../../sincromisor-frontend/src/character/vrmCharacter/vrmCharacterManager.ts)に残す。

既存の呼び出し元が動く移行用の入口を用意し、新描画器は試験から接続できるようにする。各ページの本番切り替えとデバイス喪失後の再構築は別タスク。[開始時の契約](../../../documents/design/frontend/app-shell.md)と[描画の順序](../../../documents/design/frontend/character/overview.md)を同期する。

## 完了条件

- [x] 初期化前に描画・XR開始を行わず、開始準備は描画器とモデルの両方の成功を待つ。`render: ready`の診断は描画器の初期化成功後にのみ記録する。通常の初回描画、XRの予約、環境→キャラクター→描画の順と単発描画の明示時刻を保つ。
- [x] 初期化またはモデル準備の失敗、停止・選択変更・解除で古くなった開始から、機器や表示を再開しない。シーン破棄時に`ResizeObserver`、描画予約、描画器、DOM要素、後着した未採用資源を回収でき、明示再試行でキャンバスやループが重複しない。
- [x] 開始時のキャラクター無効、同じモデルの再利用、別モデルへの交換失敗時に旧モデルを維持する動作を保つ。

## 確認方法

[シーンの試験](../../../sincromisor-frontend/src/character/scene/__tests__/vrmScene.test.ts)と[開始試験](../../../sincromisor-frontend/src/app/bootstrap/__tests__/vrmInitialization.test.ts)を使う。初期化や描画ループ登録を保留して取消しと後着、失敗後の再試行、モデル先着と描画器先着を確認する。既存のモデル交換試験と型検査を通す。

## 確認結果

- 単体試験: `vrmSceneAsyncStart.test.ts`（4件: モデル先着/描画器先着の両順序での待機・初期化前非描画・初期化後のみの `render: ready` 記録・初期化待ち/非同期ループ登録待ち中の破棄による後着資源回収・古いループコールバックとカメラ購読の無効化・非同期ループ登録失敗時の `ready` 拒否）、`vrmScene.test.ts`（5件）、`vrmInitialization.test.ts`（3件: 初回準備失敗時の候補破棄と再試行・解除時破棄を追加）、`vrmRestoreBeforeStart.test.ts`（20件）、`vrmCharacterReplacement.test.ts`（8件）、`lookingGlassXrController.test.ts`（8件）の全48件を通過。
- 静的検査・型・構造検査: Biome、`npm run typecheck`、`npm run tasks:check:frontend-structure` を通過。
- 設計文書同期: `documents/design/frontend/app-shell.md`、`documents/design/frontend/character/overview.md` を更新し Prettier で整形済み。
- `codex(gpt-6.2-sol)` レビュー指摘（破棄時の `LookingGlassXRController` ウィンドウ購読解除、`VRMCamera.dispose()` による OrbitControls 解放、非同期 `loopRegistration` 失敗の即捕捉、`prepareCandidateScene()` 同期例外時の候補破棄、型アサーション同行 `// reason:` 配置）をすべて反映済み。
- コメント点検: PASS
