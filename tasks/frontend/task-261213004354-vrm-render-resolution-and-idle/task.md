# 3D描画の内部解像度上限と非表示時の更新停止を導入する

## 目的

現行の`VRMScene`は端末の`devicePixelRatio`を上限なく適用するため、高画素密度の端末では3D描画の画素数が4〜9倍に膨らむ。また、開始後にキャラクターを非表示にしても毎フレームの更新と描画が続く。画質を保ちつつ無駄なGPU・CPU負荷を削減する。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md#現行実装と改善の余地)を参照する。前提となる作業は[全VRM画面の移行後に旧描画器の分岐を撤去する](../task-261213002038-vrm-renderer-unification/task.md)、[VRM描画の性能計測と移行前基準値を整える](../task-261213004347-vrm-render-metrics-baseline/task.md)。

## 変更範囲と判断

[描画シーン](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)と[キャラクター管理](../../../sincromisor-frontend/src/character/vrmCharacter/vrmCharacterManager.ts)を対象にする。

UIの鮮明さを維持したまま、3Dキャンバスのピクセル比に上限と内部解像度スケールの制御口を設ける。OBS透過出力では配信品質が意図せず変動しないよう固定扱いにし、XRセッション中はThree.jsのXR管理に委ねる。通常画面で`setCharacterVisible(false)`に切り替えた間は不要なキャラクター更新と描画ループを休止し、再表示時に大きな経過時間差で姿勢や揺れ物が跳ばないようタイマーを安全に復帰させる。360度動画やXRでは背景・視点の更新を継続する。[キャラクター設計](../../../documents/design/frontend/character/overview.md)に解像度と非表示時の挙動を反映する。自動の負荷連動制御は[後続タスク](../task-261213004402-vrm-adaptive-quality-control/task.md)に分ける。

## 完了条件

- [x] 通常画面で端末の`devicePixelRatio`が高い場合も3D内部解像度が上限に収まり、リサイズ・XR終了後の復帰でも上限と解像度スケールが保たれる。OBSでは固定品質を維持する。
- [x] 通常画面でキャラクターを非表示にすると描画・更新の消費が止まり、再表示時に姿勢・口形・揺れ物が大きく跳ばずに再開する。360度動画とXRの継続更新は阻害しない。
- [x] 性能計測で内部画素数の削減と非表示中の描画停止を確認し、顔・髪・眼鏡の視認性に不自然な劣化がないことを確認する。

## 確認方法

[シーンの試験](../../../sincromisor-frontend/src/character/scene/__tests__/vrmScene.test.ts)で高ピクセル比時の上限適用、リサイズ復帰、非表示時のループ休止と再表示時の時間差抑制、360度・XRでの継続を確認する。Chromeで高ピクセル比条件の見た目と内部画素数を計測して前後比較する。

## 確認結果

- 単体試験: `vrmScene.test.ts`（8件）、`vrmSceneAsyncStart.test.ts`（4件）、`vrmRendererLossRecovery.test.ts`（4件）、`vrmRenderMetrics.test.ts`（6件）、`lookingGlassXrController.test.ts`（10件）、`sincroChatSpeech.test.ts`（4件）の全36件を通過。高DPR上限1.5と解像度スケール、標準XRの`sessionend`復帰、OBS固定品質、非表示時の消去描画とThree.js r187内部`Animation.stop()`によるrAF停止、`renderOnce()`後のrAF非残置、喪失中再表示や長時間休止後の姿勢・口形・顔リターゲット・体幹経過秒・揺れ物の連続性、`VRM360Scene`・`LookingGlassVRMScene`・XR提示中の継続更新を確認した。
- 静的検査・型・構造・ビルド: Biome、`npm run typecheck`、`npm run tasks:check:frontend-structure`（`vrmScene.ts` 298行、失敗0件）、`npm run build`を通過。
- Chrome 実機計測（HeadlessChrome、1280×720、`deviceScaleFactor: 2`、`/simple-vrm/?talkMode=chat`、`aoi-1.0.7.vrm` / `default.vrm`）:
    - 通常画面: `pixelRatio: 1.5`、`1920×1080`（内部画素数 2,073,600）へ制限され、無制限のDPR 2（`2560×1440`、3,686,400画素）比で43.75%、DPR 3（8,294,400画素）比で75%の内部画素数削減を確認。スクリーンショット目視で両モデルの顔・髪・眼鏡（`aoi-1.0.7.vrm`の赤フレーム）と高DPR UI文字に不自然な劣化がないことを確認した。
    - 非表示休止と再開: 「3Dキャラクターを表示」をオフにして1.5秒間観測し、`frameDelta: 0`・`rafDelta: 0`（Three.js内部rAFを含め完全停止）とキャンバスの消去を確認。オンへ戻すと`pixelRatio: 1.5`を維持したままエラーなく再描画が再開した。
    - OBS固定品質（Chrome上の`obsstudio`模擬条件。OBS本体の実機確認は別タスク）: `deviceScaleFactor: 2`で`pixelRatio: 2`（`2560×1440`、3,686,400画素）の固定維持を確認。
- `codex(gpt-6.2-sol)`による2回のレビューを受け、Three.js r187内部rAF停止、口形・顔リターゲット・視線・体幹のタイマー初期化、喪失中再表示、標準XRの`sessionend`復帰、`renderOnce()`後のrAF停止、実効ピクセル比下限と公開APIのコメント整合を反映した。
- コメント点検: PASS
