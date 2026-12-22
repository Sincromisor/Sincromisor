# sincroFaceTrackerHelpersを責務別モジュールへ整理する

## 背景 / 目的

直近 10 日間に更新された `sincromisor-frontend/src/features/gaze/faceTracking/sincroFaceTrackerHelpers.ts`（164行）は、[コード構造ルール](../../../documents/rules/code-structure.md) §4 でアンチパターンとしている `*Helpers.ts` のまま、FaceLandmarker の生成・推論実行・スナップショット複製と ROI フォールバック補助が同居している。

新しい構造基準に従い、責務名を持つモジュールへ分割・改名して `*Helpers.ts` を撤去する。

## 完了条件（受け入れ条件）

- [x] `sincroFaceTrackerHelpers.ts` を撤去し、FaceLandmarker 生成・推論・スナップショット操作（`sincroFaceLandmarkerRuntime.ts`）と ROI 検証・全画面マッピング・フォールバック補助（`sincroFaceRoiFallback.ts`）へ責務別に分離する。
- [x] 参照元（`sincroFaceTracker.ts`）と関連テスト（`mediaPipeDelegate.test.ts` 等）を更新し、既存の振る舞いと公開型（`SincroFaceLandmarkerLike`）を維持する。
- [x] Biome・`typecheck`・対象 Vitest スイート・`npm run tasks:check:structure` がすべて通過する。

## 設計判断

- 新規ファイル名には `*Helpers` / `*Utils` / `*Common` を使わず、`tasks:check:structure` の禁止ファイル名検査を満たす責務名とする。

## スコープ境界

- 対象: `sincromisor-frontend/src/features/gaze/faceTracking/` 配下の `sincroFaceTrackerHelpers.ts`・`sincroFaceTracker.ts`・新設モジュール、および参照テスト。
- 対象外: MediaPipe 推論パラメータや顔リターゲット仕様の変更。

## 実装方針

- `sincroFaceLandmarkerRuntime.ts` へ `SincroFaceLandmarkerLike`・`SincroFaceLandmarkerInference`・`createInitialFaceMotionSnapshot`・`cloneFaceMotionSnapshot`・`createSincroFaceLandmarker`・`runSincroFaceLandmarker`・`calculateFaceInferenceFps` を移す。
- `sincroFaceRoiFallback.ts` へ `faceRoiIsUsable`・`estimateFaceCenterInFullFrame`・`uniqueFaceWarnings`・`buildFaceRoiFallbackParams` を移す。

## テスト

- `cd sincromisor-frontend && ../node_modules/.bin/biome check`（対象 4 ファイル）: PASS（エラー・警告 0）
- `npm --prefix sincromisor-frontend run typecheck`: PASS
- `npm --prefix sincromisor-frontend run test -- src/features/gaze/faceTracking src/features/gaze/trackingRuntime`: PASS（17 test files / 96 tests）
- `npm run tasks:check:structure`: PASS（`frontend-structure: strict=3, warnings=0, failures=0`）
- コメント点検: PASS（新設 2 モジュールの冒頭・公開関数 JSDoc と戻り値型明示を確認）

## ドキュメント同期の要否

内部モジュール配置の整理であり公開仕様に変更がないため、設計文書の更新は不要。
