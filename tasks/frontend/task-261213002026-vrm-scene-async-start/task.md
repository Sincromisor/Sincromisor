# 描画器の非同期初期化とVRMの開始・再試行を整合させる

## 目的

新しい描画器は初期化と描画ループ登録が非同期になる。既存のモデル準備と競合して、開始取消し後に描画や機器が動き出すことを防ぐ。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。前提となる作業は[WebGPURendererの初期化と描画方式の選択を共通化する](../task-261213002025-vrm-renderer-backend/task.md)。

## 変更範囲と判断

[VRMScene](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)が描画器、キャンバス、描画予約の寿命を持つ。[初期化処理](../../../sincromisor-frontend/src/app/bootstrap/sincroVrmInitializer.ts)は開始世代の取消しと再試行を管理し、モデルとURLの保持は[キャラクター管理](../../../sincromisor-frontend/src/character/vrmCharacter/vrmCharacterManager.ts)に残す。

既存の呼び出し元が動く移行用の入口を用意し、新描画器は試験から接続できるようにする。各ページの本番切り替えとデバイス喪失後の再構築は別タスク。[開始時の契約](../../../documents/design/frontend/app-shell.md)と[描画の順序](../../../documents/design/frontend/character/overview.md)を同期する。

## 完了条件

- [ ] 初期化前に描画・XR開始を行わず、開始準備は描画器とモデルの両方の成功を待つ。`render: ready`の診断は描画器の初期化成功後にのみ記録する。通常の初回描画、XRの予約、環境→キャラクター→描画の順と単発描画の明示時刻を保つ。
- [ ] 初期化またはモデル準備の失敗、停止・選択変更・解除で古くなった開始から、機器や表示を再開しない。シーン破棄時に`ResizeObserver`、描画予約、描画器、DOM要素、後着した未採用資源を回収でき、明示再試行でキャンバスやループが重複しない。
- [ ] 開始時のキャラクター無効、同じモデルの再利用、別モデルへの交換失敗時に旧モデルを維持する動作を保つ。

## 確認方法

[シーンの試験](../../../sincromisor-frontend/src/character/scene/__tests__/vrmScene.test.ts)と[開始試験](../../../sincromisor-frontend/src/app/bootstrap/__tests__/vrmInitialization.test.ts)を使う。初期化や描画ループ登録を保留して取消しと後着、失敗後の再試行、モデル先着と描画器先着を確認する。既存のモデル交換試験と型検査を通す。
