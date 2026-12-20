# motionDebugReplayRuntimeの正規化・派生状態・再生制御の責務分離

## 背景 / 目的

ここ10日間の変更対象フロントエンドファイル中で最大となる `sincromisor-frontend/src/pages/motionDebug/motionDebugReplayRuntime.ts`（671行、`structure-threshold-exception`）に、次の3つの異種責務が混在している。

1. 純粋な raw MediaPipe 結果の正規化処理（約125行）
2. ライブフレームとリプレイフレームの双方から更新される派生レイヤー状態の保持・パース・再計算（約170行。`MotionDebugApp` のライブ更新が再生ランタイムの状態ストアに依存する責務逆転が発生）
3. リプレイ再生ライフサイクル・VRM準備待ち・タイマー調停（約175行）

あわせて `motionDebugApp.ts` 内の NDJSON 組み立てと `createReplayLogText()` の重複も解消し、`motionDebugReplayRuntime.ts` の `structure-threshold-exception` を解消する。

## 完了条件（受け入れ条件）

- [x] raw MediaPipe 結果の正規化関数群を純粋モジュール（`motionDebugReplayRawNormalizer.ts`）へ分離する。
- [x] ライブ・リプレイ共有の派生レイヤー状態と再計算を専用ストア（`motionDebugDerivedLayerStore.ts`）へ分離し、`MotionDebugApp` と `MotionDebugReplayRuntime` の双方から参照する。
- [x] `motionDebugApp.ts` と `motionDebugReplayRuntime.ts` 間で重複する NDJSON 組み立てを共通化する。
- [x] `motionDebugReplayRuntime.ts` を300行以下に収め、`structure-threshold-exception` を解消する。
- [x] フロントエンドの Biome 検査・型検査・`pages/motionDebug` 関連 Vitest スイート・`tasks:check:frontend-structure` がすべて通過する。

## 設計判断

- 開発者専用の `motionDebug` ページ内部の整理であり、ページAPIや記録フォーマット（NDJSON）は変更しない。

## スコープ境界

- 対象: `sincromisor-frontend/src/pages/motionDebug/` 配下の `motionDebugReplayRuntime.ts`・`motionDebugApp.ts`・新設モジュールおよび関連テスト。
- 対象外: 記録フォーマット変更、モーション計算ロジック自体の仕様変更。

## 実装方針

- `motionDebugReplayRawNormalizer.ts` に raw 結果正規化と NDJSON ログ生成を配置する。
- `motionDebugDerivedLayerStore.ts` にライブ・リプレイ共通の派生レイヤー状態と再計算ロジックを集約する。
- `MotionDebugReplayRuntime` は再生ライフサイクル・VRM準備待ち・フレーム適用調停へ専念させる。

## テスト

- `cd sincromisor-frontend && npx biome check`（対象 6 ファイル）: PASS（エラー・警告 0）
- `npm --prefix sincromisor-frontend run typecheck`: PASS
- `npm --prefix sincromisor-frontend run test -- src/pages/motionDebug`: PASS（13 test files / 70 tests）
- `npm --prefix sincromisor-frontend run build`: PASS（Vite MPA ビルド通過）
- `npm run tasks:check:frontend-structure`: PASS（`motionDebugReplayRuntime.ts` が 671→292 行となり `structure-threshold-exception` を解消）
- コメント点検: PASS（新設 2 モジュールと `motionDebugReplayTimer.ts`・`motionDebugReplayRuntime.ts` の責務境界コメントを確認）

## ドキュメント同期の要否

開発者向けデバッグページの内部構造整理であり公開仕様に変更がないため、設計文書の更新は不要。
