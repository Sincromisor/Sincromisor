# WebGPURendererの初期化と描画方式の選択を共通化する

## 目的

全VRM画面を`WebGPURenderer`へ統一し、出力先に応じて内部の描画方式を決める。ページごとの独自判定や、同一キャンバスを別のAPIで再初期化する処理を避ける。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md)を参照する。前提となる作業は[VRM描画の依存関係を更新して新材質の読み込みを確認する](../task-261213002025-vrm-renderer-dependencies/task.md)。

## 変更範囲と判断

[シーン](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)から利用できる描画器の生成処理を設ける。[Three.jsの設定](https://threejs.org/docs/pages/WebGPURenderer.html)の自動選択と`forceWebGL`を使う（2026年12月13日参照）。現在の画面には後続で接続する。

## 完了条件

- [x] 通常の`simple-vrm`と`motion-debug`ではWebGPUを優先し、利用できない場合は同じ新描画器のWebGL 2へ移る。既存の`obsstudio`判定で識別するOBSと、Looking Glassを開始できる`looking-glass-vrm`・`vrm360`は初回から`forceWebGL: true`に固定する。
- [x] 試験・比較用途で描画方式（`forceWebGL`）を呼び出し側から明示指定できる。一般向けの利用者設定や診断送信形式は追加しない。
- [x] 初期化完了を待てて、実際に使われた描画方式（WebGPU / WebGL 2）を呼び出し側や検証から識別できる。両方式が利用できない場合は失敗を呼び出し元へ返し、`dispose()`で未採用の描画資源を解放する。
- [x] 透過、アンチエイリアス、色空間、寸法、ピクセル比の現行値を維持する（解像度上限の導入は[別タスク](../task-261213004354-vrm-render-resolution-and-idle/task.md)に分ける）。

## 確認方法

ページとOBS判定ごとの生成引数、初期化失敗、設定と実際の描画方式が違う場合を単体試験で確認する。Chromeで新描画器によるWebGL 2固定の描画を確認する。WebGPU実機での確認は[比較タスク](../task-261213002027-vrm-webgpu-device/task.md)に分ける。

## 確認結果

- 単体試験: `vrmRendererBackend.test.ts`（4件）で、ページ種別・OBS判定・試験用明示指定による `forceWebGL` 選択、透過/AA/SRGB/寸法/DPR の維持、自動選択から WebGL 2 移行時の実バックエンド識別、WebGPU 成功時の識別、初期化失敗・バックエンド未識別時の `dispose()` 回収を確認した。
- 静的検査・型・構造検査: Biome、`npm run typecheck`、`npm run tasks:check:frontend-structure` を通過。
- Chrome 実描画確認: HeadlessChrome 159 で `createWebGpuVrmRenderer({ page: "looking-glass-vrm", width: 128, height: 128, pixelRatio: 1 })` を実行し、`actualBackend: "webgl2"`、透過背景（四隅 RGBA `[0, 0, 0, 0]`）、SRGB 描画色（中央 `[255, 51, 102, 255]`）、描画統計取得および `dispose()` 完了を確認した。
- コメント点検: PASS
