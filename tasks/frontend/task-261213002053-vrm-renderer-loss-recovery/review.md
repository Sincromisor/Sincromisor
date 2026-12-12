# レビュー: task-261213002053-vrm-renderer-loss-recovery

## 判定

APPROVED

## 理由・申し送り

- 初期化後の喪失は、開始前の初期化失敗とは発生時点と利用中の資源が異なる。再構築の要否を採用版の通知と復旧機能で判断し、喪失した描画器、復旧候補、現行の資源を区別する完了条件は妥当である。
- 通常の開始処理は体験が稼働中のとき再実行されない。失敗時の明示再試行が稼働中にも届き、描画だけを再準備できることを確認する。診断の復帰は新しい描画器で表示を再開した時点で記録する。[開始制御](../../../sincromisor-frontend/src/app/controller/sincroAppLifecycleController.ts)、[診断の型](../../../sincromisor-frontend/src/shared/logging/browserDiagnostics.ts)

## 自律補完

- `AUTO_FIX` として、Looking Glassは既存の制御処理に終了を委譲し、通常のWebXRはそのセッションの所有者と連携して終了する。終了に失敗した場合も、旧セッションの解放を確認する前に次の没入表示を開始しない。[Looking Glass制御](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassXrController.ts)、[シーンのXR開始処理](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)
- `AUTO_FIX` として、WebGLは既存の `webgl`、WebGPUは既存の `render` と `lost`・`restored` の組で診断できる。受信側の語彙を追加する必要はない。[診断の通信契約](../../../documents/design/contracts/frontend-rtc.md)
