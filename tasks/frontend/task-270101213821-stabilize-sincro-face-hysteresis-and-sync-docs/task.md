# sincro顔表現のヒステリシス安定化・笑顔連動と動作設計文書の同期

## 背景 / 目的

カメラ顔追跡を行う `sincro` モードでは、[sincroFaceExpressionRetargeter.ts](../../../sincromisor-frontend/src/character/retargeting/sincroFaceExpressionRetargeter.ts) が単一のデッドバンド（`expressionDeadband = 0.035`）のみで各表現を切り分けているため、笑顔や目線・まばたきの境界付近で表情がちらつきやすい。また、`mouthSmileLeft` / `mouthSmileRight` は口形（`ih` / `ee`）への反映に留まり、カメラで笑ったときの目元の微笑み（`happy` プリセット等）に連動していない。

あわせて、一連のキャラクターアニメーション見直しタスク（Task 1〜5）で行ったまばたき・視線・頭部・表情・待機揺らぎ・`chat` 腕発話ジェスチャー・リップシンクの刷新内容を [motion.md](../../../documents/design/frontend/character/motion.md) 等へ同期し、全体の統合確認を完了する。

## 完了条件（受け入れ条件）

- [x] `SincroFaceRetargeter` が笑顔強度（`happy`）や境界値に対してヒステリシス（ON閾値 > OFF閾値）を適用し、閾値付近の入力揺らぎで表情が細かくオン・オフ反転しない。
- [x] `sincro` モードでカメラの笑顔（`mouthSmileLeft` / `mouthSmileRight`）から抽出した微笑みを、口形 viseme との干渉を抑えた形で VRM の `happy` 表情へ控えめに反映でき、トラッキングロスト時は滑らかに `0` へ復帰する（AI発話中・`allowFaceRetarget=false` 時は適切に調停）。
- [x] [motion.md](../../../documents/design/frontend/character/motion.md)（および必要なら [overview.md](../../../documents/design/frontend/character/overview.md)）を最新のアニメーション仕様（指数分布まばたき、目先行多段追従、表情クロスフェード・オーバーシュート、パーリンノイズ＋位相差待機、chat腕・発話ジェスチャー合成、リップシンク非対称AR・ヒステリシスゲート、sincro笑顔ヒステリシス）へ同期する。
- [x] フロントエンドのテスト（`npm run test`）、静的検査（`npm run check`）、構造検査（`npm run tasks:check:structure`）、型チェック（変更ファイルエラー0件）が通過する。

## 設計判断

- `FaceEmotionController` の口形 viseme 重複 morph bind 除去済みプリセットを活用（または同等の安全境界を維持）し、モデル個体差で `happy` プリセットが無い場合は例外停止せず無視する。
- `sincro` 顔リターゲットの既存の出力フィールド（`blink`, `look*`, `aa/ih/ou/ee/oh`）の後方互換を維持し、`happy` は追加フィールドとして扱う。

## スコープ境界

- **対象**: `sincromisor-frontend/src/character/retargeting/`（`sincroFaceRetargetTypes.ts`, `sincroFaceExpressionRetargeter.ts`, `sincroFaceRetargetMath.ts`, `sincroFaceRetargeter.ts`）、`sincromisor-frontend/src/character/behavior/faceEmotionController.ts`（`sincro` 笑顔受け口）、`sincromisor-frontend/src/character/vrmCharacter/vrmCharacterFrameUpdater.ts`、対応テスト、および `documents/design/frontend/character/motion.md`（必要に応じ `overview.md`）。
- **対象外**: MediaPipe モデル変更、サーバー側プロトコル変更。

## 実装方針

1. `SincroFaceRetargetedExpressions` に `happy` を追加し、ヒステリシス状態を持つ笑顔抽出ロジックを `SincroFaceRetargeter` へ組み込む。
2. `FaceEmotionController` で `sincro` 顔追跡が有効かつ AI 感情再生中でない場合に `sincroFace.expressions.happy` を安全に反映する。
3. 単体テストでヒステリシスのちらつき抑止・ロスト時復帰・AI感情との調停を検証する。
4. `documents/design/frontend/character/motion.md` を Task 1〜6 の実装に合わせて同期し、全体統合確認を実行する。

## テスト

- キャラクター・リップシンク・chat発話系 Vitest（`src/character/`、`src/features/audio/audioLipSync/`、`src/app/controller/__tests__/sincroChatSpeech.test.ts`）: 全 104 ファイル通過（`vrmSceneAsyncStart.test.ts` の回帰および独立評価指摘の非有限値ガード回帰テスト含む）。
- フロントエンド全体 `npm run test`: 今回の変更範囲の失敗 0 件（既存の未導入パッケージ `@simplewebauthn/browser` 起因の `features/admin/__tests__/adminApiClient.test.ts` と `features/auth/__tests__/talkAuthGuard.test.ts` のみ対象外失敗）。
- Biome 検査・`npm run check:md`: 通過。
- `npm run typecheck`: 変更・新規ファイルはエラー 0 件（既存の `src/features/auth/*` 4 件のみ）。
- `npm run tasks:check:structure`: `frontend-structure: inventory=30, strict=13, warnings=0, failures=0` で通過。
- 独立評価（`Gemini Helium High`）: 初回指摘（非有限値ガード3件等）を修正・再評価し、最終判定 `PASS`（詳細は `eval.md`）。
- コメント点検: PASS（`sincro` 笑顔ヒステリシス・調停・非有限値防御の日本語コメントと `motion.md` の数値一致を確認）。

## ドキュメント同期の要否

必須（本タスクの完了条件として `documents/design/frontend/character/motion.md` を同期する）。
