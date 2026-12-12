# 動作計算と360度照明の重複処理を削減する

## 目的

現行の毎フレーム更新では、モデル交換まで不変なプロファイル変換や同一観測に対するリターゲット計算、動画フレーム未更新時の360度照明計算が描画フレームごとに繰り返されている。描画器の種類に依存しないCPU側の無駄を先に削る。

[描画刷新の調査報告](../../../documents/research/vrm-rendering/README.md#動作と描画の時間を分ける)を参照する。前提となる作業は[VRM描画の性能計測と移行前基準値を整える](../task-261213004347-vrm-render-metrics-baseline/task.md)。

## 変更範囲と判断

[キャラクター管理](../../../sincromisor-frontend/src/character/vrmCharacter/vrmCharacterManager.ts)、[360度動画シーン](../../../sincromisor-frontend/src/character/vrm360/vrm360Scene.ts)、[360度動画の光源参照](../../../sincromisor-frontend/src/character/vrm360/sphereVideo.ts)を対象にする。

モデル固有の最小プロファイルはモデル採用時にキャッシュし、毎フレームの不要な一時オブジェクト生成（腰位置計算の`clone`や未更新時の`Vector3`生成など）を抑える。同一観測に対する重複計算を抑えつつ、状態を持つIK・角速度制限・姿勢合成器の更新間隔変更は動作検証を要するため本件には含めない。360度動画の照明更新は動画フレームの変化を基準にし、リフレッシュレートで追従速度が変わらないようにする。Worker化や`OffscreenCanvas`移行は計測後の判断とし、本件では行わない。

## 完了条件

- [x] モデル固有の変換結果がモデル交換まで再利用され、同一観測の連続フレームで不要な再計算と一時割り当てを抑える。
- [x] 360度動画の照明位置・照度は動画フレーム変化時または経過時間基準で更新し、同じ動画フレームの連続描画で照明が過剰に平滑化・再生成されない。
- [x] [口形の制御規則](../../../documents/design/frontend/character/motion.md)、単発再生の明示時刻、モデル交換時の状態リセットを維持し、性能計測で動作・シーン更新のCPU時間に退行がないことを確認する。

## 確認方法

同一観測での重複削減とモデル交換時のキャッシュ更新、360度照明のフレーム変化追従を単体試験で確認する。[既存の口形試験](../../../sincromisor-frontend/src/app/controller/__tests__/sincroChatSpeech.test.ts)、既存のポーズ・再生試験、型検査を通し、計測基盤で動作更新のCPU時間を前後比較する。

## 確認結果

- 単体試験: `vrmCharacterMotionDedup.test.ts`（モデル採用時キャッシュ・同一観測フォールバック再利用・モデル交換時更新）、`sphereVideoLighting.test.ts`（同一動画フレームでの照明更新スキップ・オブジェクト再利用・フレーム変化追従）、`vrmCharacterReplacement.test.ts`（8件）、`sincroChatSpeech.test.ts`（4件）、`character/retargeting/__tests__/`（全件）の計31件を通過。
- 静的検査・型・構造・ビルド: Biome、`npm run typecheck`、`npm run tasks:check:frontend-structure`、`npm run build` を通過。
- Chrome 性能計測の前後比較（1280×720 / DPR 1 / `room` シーン / 定常35フレーム）:
    - `default.vrm`: 動作更新 CPU 中央値 1.3ms → 1.2ms（p95 1.83ms → 1.50ms、p99 3.95ms → 1.63ms）、環境更新 CPU 0.0ms（退行なし）。
    - `aoi-1.0.7.vrm`: 動作更新 CPU 中央値 1.7ms → 1.7ms、環境更新 CPU 0.0ms（退行なし）。
- `codex(gpt-6.2-sol)` レビュー指摘（複製後スナップショットでのフォールバック同一性判定、360度照明戻り値オブジェクト再利用、`VRMLight` コメント同期、テスト内 `// reason:` 追記）を反映済み。
- コメント点検: PASS
