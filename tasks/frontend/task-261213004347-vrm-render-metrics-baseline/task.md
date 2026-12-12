# VRM描画の性能計測と移行前基準値を整える

## 目的

描画基盤の移行や軽量化の効果を判断するには、移行前（現行の`WebGLRenderer`）と移行後を同じ条件・同じ尺度で比較する必要がある。実測なしに描画命令数だけから高速化を推定しない。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md#実施順と採用判断)を参照する。

## 変更範囲と判断

[描画シーン](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)と[キャラクター管理](../../../sincromisor-frontend/src/character/vrmCharacter/vrmCharacterManager.ts)に、軽量な描画計測フック（フレーム間隔の中央値・95・99パーセンタイル、環境更新・動作更新・描画送出のCPU時間、内部画素数、描画命令数と三角形数、使用中の描画方式、入力受領から描画までの遅延）を追加する。

計測は開発・試験用の取得窓口に閉じ、一般向けUI設定やサーバー送信の診断形式は増やさない。初期化時間を定常区間に混ぜない。描画器の移行や品質変更の実装は後続タスクに分け、本件では現行経路の基準値を記録するところまでを扱う。

## 完了条件

- [x] 通常画面と単体・ブラウザー試験から、フレーム間隔（中央値・95・99パーセンタイル）、処理別のCPU時間、内部画素数、描画命令数・三角形数、使用中の描画方式、同一時計で測った入力受領から描画までの遅延を取得できる。計測未有効時の通常描画への負荷を抑える。
- [x] 同梱の2モデル（`default.vrm`、`aoi-1.0.7.vrm`）と同一の画面寸法・シーン（標準室内、上半身の落ち影、窓辺、透過）・入力条件で、現行の`WebGLRenderer`の基準値を取得し、[調査報告](../../../documents/research/vrm-rendering/README.md#実施順と採用判断)に測定環境とあわせて記録する。
- [x] 既存の描画順序、口形・姿勢の入力契約、サーバー診断の送信形式を変更しない。

## 確認方法

計測の集計（中央値・95・99パーセンタイル・区間リセット）と処理別時間の記録を単体試験で確認する。Chromeで通常画面を開き、同梱モデルと各シーンの定常基準値を取得して記録する。ネイティブWebGPUやLooking Glass実機は不要。

## 確認結果

- 単体試験: `vrmRenderMetrics.test.ts`（6件）、`vrmScene.test.ts`（5件）、`vrmInitialization.test.ts`（2件）、`sincroChatSpeech.test.ts`（4件）の全17件を通過。未有効時の非割り当て・非計測、区間開始前の古い入力除外、同一入力の重複非計上、再生仮想時刻の除外、WebGL/WebGPU 統計読み取りを確認した。
- 静的検査・型・構造・ビルド: Biome、TypeScript (`npm run typecheck`)、フロントエンド構造検査 (`npm run tasks:check:frontend-structure`)、`npm run build` を通過。
- Chrome 定常基準値計測: HeadlessChrome 159（1280×720 / DPR 1 / SwiftShader WebGL 2）で同梱2モデル × 4シーン（`room`, `room-shadow`, `window`, `obs`）の定常35フレームを計測し、[調査報告](../../../documents/research/vrm-rendering/README.md#移行前基準値現行-webglrenderer)へ記録した。
- `codex(gpt-6.2-sol)` による設計調査・実装レビューを受け、区間開始前入力の除外、未有効時・入力記録時の不要割り当て削減、ウィンドウAPIの計測専用化、スナップショットJSDoc補足を反映した。
- コメント点検: PASS
