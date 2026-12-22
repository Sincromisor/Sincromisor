# VRMキャラクター更新・描画ライフサイクル・トラッカーWorkerの責務分割を整理する

## 背景 / 目的

ここ10日間の WebGPURenderer 移行・省GPU描画・MediaPipe CPU委譲の追加に伴い、フロントエンドの3領域に [コード構造ルール](../../../documents/rules/code-structure.md) と [TypeScriptコーディング規約](../../../documents/rules/coding-ts.md) 上の構造課題が蓄積している。

- `character/vrmCharacter/vrmCharacterManager.ts`（441行、`structure-threshold-exception`）の `update()` が112行の単一メソッドとなっており、非同期VRM読込/入替と毎フレーム姿勢合成・ボーン適用が1クラスに同居している。
- `character/scene/vrmScene.ts`（299行）と `vrmSceneFrameExecution.ts`（293行）で300行上限を回避する寄せ集めが起きており、`vrmSceneFrameExecution.ts` にフレーム実行・シーングラフ構築・描画器初期化/喪失復旧配線（`setupVrmSceneLifecycle` 103行・戻り値型未明示）の3責務が混在し双方向結合している。また `vrmIdleFrameRateController.ts` L275 に理由なしの `as Partial<PointerEvent>` が残っている。
- `features/gaze/trackingRuntime/sincroTrackerWorkerHelpers.ts`（270行）がアンチパターンの `*Helpers.ts` として4つの異種責務を寄せ集めており、`sincroTracker.worker.ts` の `initialize()` / `initializeOptionalPasses()` が位置引数5個を超過している。

描画・トラッキングの振る舞いを変えずに責務単位へ再構成する。

## 完了条件（受け入れ条件）

- [x] `vrmCharacterManager.ts` から毎フレームの姿勢合成・ボーン適用を専用モジュールへ抽出し、`update()` を60行未満・`vrmCharacterManager.ts` を300行以下にして `structure-threshold-exception` を解消する。
- [x] `vrmSceneFrameExecution.ts` の責務混在（シーングラフ構築・描画器ライフサイクル配線・フレーム実行）を分離し、`setupVrmSceneLifecycle` 相当の戻り値型を明示して100行超の単一関数を解消する。
- [x] `vrmIdleFrameRateController.ts` の理由なし型アサーションを安全な型ガードへ置き換える。
- [x] `sincroTracker.worker.ts` の位置引数5個を設定オブジェクトへ集約し、`sincroTrackerWorkerHelpers.ts` を責務名のファイル群へ分割・改名して削除する。
- [x] フロントエンドの Biome 検査・型検査・対象 Vitest スイート・`tasks:check:frontend-structure` がすべて通過する。

## 設計判断

- `character/scene/` の品質制御・計測・休止・可変FPSモジュール群は責務が明快で300行未満のため再分割しない。
- VRM 初期化・デバイス喪失復旧・モデル入替時の破棄順序など既存のライフサイクル契約は維持する。

## スコープ境界

- 対象: `sincromisor-frontend/src/character/vrmCharacter/`、`sincromisor-frontend/src/character/scene/`、`sincromisor-frontend/src/features/gaze/trackingRuntime/` の該当ファイル群および関連テスト。
- 対象外: 描画品質ポリシー・MediaPipe 推論ロジック・UI コンポーネントの仕様変更。

## 実装方針

- `vrmCharacterFrameUpdater.ts` を新設し、時計計算・`poseComposer.compose` 入力生成・ボーン/モーフ反映と診断注釈を小さな関数へ分割する。
- `vrmSceneFrameExecution.ts` からシーングラフ構築とライフサイクル配線を分離し、`vrmScene.ts` の詰めた空行も含めて読みやすい構成へ整える。
- `sincroTrackerWorkerHelpers.ts` を責務別ファイル（例: WASMシム・停止スナップショット・推論パス実行）へ分割し、`sincroTracker.worker.ts` の初期化引数を `WorkerTrackerInitOptions` に集約する。

## テスト

- `cd sincromisor-frontend && npx biome check`（対象 12 ファイル）: PASS（エラー・警告 0）
- `npm --prefix sincromisor-frontend run typecheck`: PASS
- `npm --prefix sincromisor-frontend run test -- src/character/vrmCharacter src/character/scene src/features/gaze/trackingRuntime src/pages/motionDebug`: PASS（50 test files / 248 tests）
- `npm run tasks:check:frontend-structure`: PASS（`strict=12, warnings=0, failures=0`、`vrmCharacterManager.ts` の `structure-threshold-exception` を解消）
- コメント点検: PASS（新設・変更モジュールの冒頭役割・公開型 JSDoc・所有権境界コメントを確認）

## ドキュメント同期の要否

公開API・画面仕様を変更しない内部構造整理のため、設計文書の更新は不要。
