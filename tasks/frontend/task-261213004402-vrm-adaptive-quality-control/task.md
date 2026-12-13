# 輪郭線・落ち影・解像度の品質制御で画質と描画性能を両立する

## 目的

同梱の2モデルでは輪郭線が描画三角形数の約半分を占め、上半身の落ち影や高解像度描画と重なると端末によってはフレーム間隔が悪化する。顔・髪・表情などの見栄えを保ちながら、負荷に応じて段階的に描画負荷を抑える品質制御を整える。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md#実施順と採用判断)を参照する。前提となる作業は[VRM描画の性能計測と移行前基準値を整える](../task-261213004347-vrm-render-metrics-baseline/task.md)、[3D描画の内部解像度上限と非表示時の更新停止を導入する](../task-261213004354-vrm-render-resolution-and-idle/task.md)。

## 変更範囲と判断

[描画シーン](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)、[上半身の落ち影](../../../sincromisor-frontend/src/character/scene/vrmUpperBodyShadows.ts)と、新設する品質制御モジュールを対象にする。

負荷の段階調整は、見た目の影響が小さい順（内部解像度スケールの段階調整、顔・髪・眼鏡以外の輪郭線省略、必要時の落ち影抑制）に適用する。品質の低下と復帰には別々の判定条件と継続時間（ヒステリシス）を設け、境界付近で頻繁に切り替わらないようにする。OBS透過出力では配信中の画面変化を避けるため自動品質低下を無効にし、出力品質を固定する。モデル交換時には新モデルの材質へ現在の品質段階を適用し、元の材質表示状態へ戻せるようにする。[キャラクター設計](../../../documents/design/frontend/character/overview.md)に品質制御の方針を同期する。

## 完了条件

- [x] 計測基盤のフレーム間隔から負荷を判定し、低下と復帰で異なる判定条件と継続時間を用いて品質段階を切り替えられる。OBSでは品質を固定し、自動低下させない。
- [x] 輪郭線の段階制御では顔・髪・眼鏡の輪郭を維持し、衣服などの輪郭から省略できる。モデル交換や品質復帰時に材質の元の表示状態を正しく復元する。
- [x] 同梱の2モデルで各品質段階の描画三角形数・描画命令数・内部画素数・フレーム間隔の変化と、口形・表情・顔周りの見た目に破綻がないことを確認する。

## 確認方法

品質制御の状態遷移（低下・復帰のヒステリシス、OBS固定、モデル交換時の適用と復元、顔・髪輪郭の保持）を単体試験で確認する。Chromeで同梱2モデルの各品質段階を描画し、計測指標と見た目の比較結果を記録する。

## 確認結果

- 単体試験: `vrmAdaptiveQuality.test.ts`（5件）、`vrmUpperBodyShadows.test.ts`（2件）、`vrmScene.test.ts`（8件）、`vrmSceneAsyncStart.test.ts`（4件）、`vrmRendererLossRecovery.test.ts`（4件）、`vrmRenderMetrics.test.ts`（6件）、`vrmCharacterReplacement.test.ts`（4件）、`sincroChatSpeech.test.ts`（4件）の全8ファイル・37件を通過。低下（25 ms以上・2秒継続）と復帰（18 ms以下・8秒継続・中間不感帯・復帰直後再低下時の30秒保留・1秒かつ10フレームのウォームアップ）、効果の無い段階のスキップ、OBSブラウザーソースおよび`obs`透過シーン双方での`full`固定と実DPR維持、同梱2モデルおよび`Hair01_Cloth`等の輪郭保護・省略・元`visible`復元とモデル交換時整合、`room-shadow`→`window`切替時の動的光源方向保持、落ち影抑制のシーン切替・描画器再構築跨ぎ維持、計測基盤と自動判定の同一`performance.now()`時刻源共有、XR提示中の自動判定停止を確認した。
- 静的検査・型・構造・ビルド: Biome、`npm run typecheck`、`npm run tasks:check:frontend-structure`（失敗0件）、`npm run build`を通過。
- Chrome 実機計測（HeadlessChrome、1280×720、`deviceScaleFactor: 2`、SwiftShader WebGL 2、`/simple-vrm/?talkMode=chat`、各段階ウォームアップ後に計測区間リセット）:
    - 通常室内（`room`）:
        - `default.vrm`: `full`（1920×1080・2,073,600画素・17命令・67,477三角形・中央値 521.7 ms）→ `resolution-high`（1632×917・1,496,544画素・394.7 ms）→ `resolution-low`（1343×755・1,013,965画素・291.5 ms）→ `reduced-outlines`（16命令・66,267三角形・省略3材質・280.7 ms、画素数 -51.1%・間隔 -46.2%）。
        - `aoi-1.0.7.vrm`: `full`（1920×1080・2,073,600画素・20命令・52,655三角形・中央値 693.2 ms）→ `resolution-high`（476.5 ms）→ `resolution-low`（308.0 ms）→ `reduced-outlines`（19命令・49,967三角形・省略1材質・302.6 ms、間隔 -56.3%）。
    - 上半身落ち影（`room-shadow`）:
        - `default.vrm`: `full`（37命令・137,593三角形・中央値 597.9 ms）→ `reduced-outlines`（33命令・133,853三角形・354.8 ms）→ `reduced-shadows`（16命令・66,267三角形・302.1 ms、命令数 -56.8%・三角形数 -51.8%・間隔 -49.5%）。
        - `aoi-1.0.7.vrm`: `full`（34命令・104,597三角形・中央値 599.9 ms）→ `reduced-outlines`（32命令・99,221三角形・342.4 ms）→ `reduced-shadows`（19命令・49,967三角形・313.5 ms、命令数 -44.1%・三角形数 -52.2%・間隔 -47.7%）。
    - 見た目・OBS確認: 両モデルの`full`・`reduced-outlines`・`reduced-shadows`をスクリーンショット目視で比較し、顔・目・口・髪・`aoi-1.0.7.vrm`の赤眼鏡フレームの輪郭保持と表情・口形への破綻がないことを確認。Chrome上の`obsstudio`模擬条件で`setQualityTier("reduced-shadows")`を指定しても`effectiveTier: "full"`・`pixelRatio: 2`（3,686,400画素）・`omittedOutlineCount: 0`・`allowUpperBodyShadows: true`に固定されることを確認した。
- `codex(gpt-6.2-sol)`による設計調査および実装レビューを受け、OBS透過シーン時の実DPR固定、`room-shadow`→`window`切替時の動的光源方向保持、英字数字境界（`Hair01_Cloth`）の保護、元から非表示の輪郭のみのモデルでの段階スキップ、計測基盤と自動判定の同一`performance.now()`時刻源共有、ウィンドウAPI重複展開の除去、再復帰保留コメントの補足を反映した。
- コメント点検: PASS
