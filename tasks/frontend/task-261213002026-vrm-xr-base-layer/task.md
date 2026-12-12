# Looking GlassのセッションだけでXRWebGLLayerを選ぶ処理を検証する

## 目的

Chromeで標準の`XRWebGLBinding`にLooking Glassのセッションを渡すと型エラーになる。`forceWebGL: true`だけでは解消しないため、画面の移行前に実際の新描画器で安全な分岐を確立する。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md#looking-glassとwebgpuの併用条件)を参照する。前提となる作業は[WebGPURendererの初期化と描画方式の選択を共通化する](../task-261213002025-vrm-renderer-backend/task.md)。

## 変更範囲と判断

[XR制御](../../../sincromisor-frontend/src/character/lookingGlass/lookingGlassXrController.ts)から使える小さな接続処理と回帰試験を用意する。対象は採用版の`WebGPURenderer`のWebGL 2経路。ページへの配線は[後続](../task-261213002027-vrm-webgpu-xr/task.md)で行う。

採用版に公式なレイヤー選択方法があれば優先する（関連報告: [Three.js Issue #31432](https://github.com/mrdoob/three.js/issues/31432)、2026年12月13日参照）。r187ではセッションの登録と毎フレームの視点取得の両方でレイヤーを選ぶ。必要ならLooking Glassから取得したセッションを`WeakSet`などで区別し、対象版に限定した最小の修正をリポジトリで管理する。`node_modules`への手作業やブラウザー全体のAPIの削除に頼らない。

## 完了条件

- [ ] ブラウザー標準の投影レイヤーが存在する条件でもLooking Glassでは`XRWebGLLayer`を使い、視点取得を含めて同じレイヤーを参照する。通常のXRセッションではThree.js本来の選択を保つ。
- [ ] 開発時と本番ビルドで同じ分岐が有効になる。依存実装に修正が要る場合は、クリーンな依存導入後も再現でき、更新で適用先が変われば検出できる。修正の理由と撤去条件を記す。
- [ ] 実際のThree.js・ポリフィルで開始、異なる複数の描画領域、終了後の通常描画、再開を確認できる。

## 確認方法

Chromeで外部機器との通信と校正値を模擬し、実際の`navigator.xr.requestSession`と`renderer.xr.setSession`を通す。標準投影レイヤーがあることを確かめ、未対策時の失敗と対策後の結果を比較する。標準セッションの分岐は単体試験で確認する。実機の画質判定とアプリの開始制御は含めない。
