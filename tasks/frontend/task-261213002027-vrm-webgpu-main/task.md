# 通常画面とOBSをWebGPURendererへ移行する

## 目的

準備済みの描画器、材質、顔アイコン、照明を`simple-vrm`で組み合わせる。通常はWebGPUを優先し、OBSでは同じ新描画器をWebGL 2に固定して透過配信を維持する。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。前提となる作業は[新しいVRM材質で透過の顔アイコンを撮影する](../task-261213002026-vrm-node-portrait/task.md)、[描画器の非同期初期化とVRMの開始・再試行を整合させる](../task-261213002026-vrm-scene-async-start/task.md)、[新しい描画器で上半身の落ち影と室内照明を維持する](../task-261213002026-vrm-node-shadows/task.md)、[VRM描画の性能計測と移行前基準値を整える](../task-261213004347-vrm-render-metrics-baseline/task.md)。

## 変更範囲と判断

[通常画面の初期化](../../../sincromisor-frontend/src/app/bootstrap/sincroVrmInitializer.ts)と[描画シーン](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)を対象にする。[ページ構成](../../../documents/design/frontend/pages.md)と[キャラクター設計](../../../documents/design/frontend/character/overview.md)に選択条件を記す。実機比較用に試験・検証から描画方式（`forceWebGL`）を指定できる内部口を通し、一般向けの設定は増やさない。XR・動作検証画面は個別タスクで移行し、この段階では未移行の呼び出しを壊さない。

## 完了条件

- [ ] 手動開始とOBS自動開始の両方が新描画器と新材質を使う。WebGPUが使えない端末でもWebGL 2で表示し、両方の初期化が失敗したら成功扱いせず、再試行できる。
- [ ] 室内、窓辺、落ち影、透過の切り替え、画面寸法とカメラ操作、モデル選択・交換、顔アイコンが既存の手順で動く。会話・同期の姿勢と口形の入力契約を変更しない。
- [ ] 通常画面でLooking Glassのポリフィルを初期化しない。旧描画器に戻さず、実際に利用した描画方式を確認できる。

## 確認方法

[開始試験](../../../sincromisor-frontend/src/app/bootstrap/__tests__/vrmInitialization.test.ts)でOBSの識別と無効時の挙動を確認する。Chromeの通常画面で同梱VRMの表示、シーン切り替え、交換・再開を確認し、[口形の回帰試験](../../../sincromisor-frontend/src/app/controller/__tests__/sincroChatSpeech.test.ts)とビルドを通す。実機比較とOBS本体での確認は[WebGPU実機](../task-261213002027-vrm-webgpu-device/task.md)と[OBS](../task-261213002028-vrm-webgpu-obs/task.md)に分ける。
