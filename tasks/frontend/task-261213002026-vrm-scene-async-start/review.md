# レビュー: task-261213002026-vrm-scene-async-start

## 判定

APPROVED

## 理由・申し送り

- 描画器とモデルの準備を待つ要件は、非同期初期化中の開始取消しを既存の開始契約に適用するために必要である。シーン、開始世代、モデルの担当範囲と、資源の回収から再試行までの確認方法は実装可能な単位になっている。
- 現行の初期化処理はモデルの読込完了前に `activeScene` を設定して描画を開始する。試験では、描画ループの登録待ちに開始を取り消し、登録の完了後にも古い描画コールバックやXR開始操作が有効にならないことを確認する。両方の準備が成功した場合は、現行の描画順序と指定された再生時刻を確認する。[初期化処理](../../../sincromisor-frontend/src/app/bootstrap/sincroVrmInitializer.ts)、[描画順序の試験](../../../sincromisor-frontend/src/character/scene/__tests__/vrmScene.test.ts)

## 自律補完

- `AUTO_FIX` として、初回準備に失敗した候補の回収と、表示済みシーンでのモデル交換失敗を区別する。前者は次の開始時に準備し直せるようにし、後者は既存の表示を維持する。[開始時の契約](../../../documents/design/frontend/app-shell.md)
