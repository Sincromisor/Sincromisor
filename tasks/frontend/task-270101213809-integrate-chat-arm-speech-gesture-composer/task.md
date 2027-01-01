# chatモード腕待機揺れ・AI発話ジェスチャーの姿勢合成統合（弧の軌道・位相差）

## 背景 / 目的

本番の上半身姿勢適用が全面 `setNormalizedPose(finalPose)` へ移行された後、[sincroVrmPoseComposerLayers.ts](../../../sincromisor-frontend/src/character/runtime/sincroVrmPoseComposerLayers.ts) では `chat` モードの左右腕（`upperArm`, `lowerArm`, `hand`）が毎フレーム固定の `CHARACTER_ARM_REST_POSE` で上書きされており、旧 [armBoneController.ts](../../../sincromisor-frontend/src/character/vrmCharacter/armBoneController.ts) にあった腕の待機揺れや AI 発話ジェスチャーが本番へ反映されていない。また、`chatTorsoOffsets` 側の `aiSpeaking`・`aiGesture`・`aiSpeechBeatDirection` も `0` 固定のままである。

その結果、`chat` モードでは話していても腕が完全に静止し、体幹も発話内容に反応しない硬い見た目になっている。既存の `VrmPoseComposer` のレイヤー構造を活かし、`chat` モードの腕待機揺れ・AI発話ジェスチャーと体幹発話連動を、弧の軌道・位相差・予備動作・フォロースルー付きで正式に統合する。

## 完了条件（受け入れ条件）

- [x] `SincroVrmPoseComposerService` / `sincroVrmPoseComposerLayers.ts` が `chat` モード時に AI 発話状態（`isSpeaking`, `expressionCode`, `beatId`, `beatKind`, `beatIntensity`）を受け取り、体幹・肩の AI 発話連動（`aiSpeaking`, `aiGesture`, `aiSpeechBeatDirection`, `expression`）を有効化する。
- [x] `chat` モードの左右腕（`upperArm`, `lowerArm`, `hand`）に対し、ノイズ・呼吸に連動した待機揺れと、AI発話時の控えめなジェスチャーを姿勢合成レイヤー（`fallback` または `idle` / `style` 層）として適用する。
- [x] 腕の待機揺れ・発話ジェスチャーに、上腕→前腕→手首の位相差伝播、肘を軸にした弧の軌道（Arc）を意識した回転配分、発話ビート時の小さな予備動作とフォロースルー（余韻）を持たせる。
- [x] `sincro` / `translate` モードで腕追跡が有効な場合は従来どおり追跡層が優先され（`tracking_owns_bone`）、`chat` モード以外へ意図しない腕動作が漏れない。
- [x] 既存および新規の Vitest 単体テスト（姿勢合成・腕揺れ・発話ビート・モード境界）、Biome 検査、型チェック、`npm run tasks:check:structure` が通過する。

## 設計判断

- 全面 `setNormalizedPose(finalPose)` の単一適用経路は維持し、旧 `ArmBoneController` を本番ループへ戻すのではなく `VrmPoseComposer` の正規化姿勢レイヤーとして計算する。
- 依存タスク（`task-270101213732-organic-idle-torso-leg-motion`）で導入した 1D パーリンノイズと体幹位相差を腕側にも連続伝播させる。
- 各ファイルが 300 行を超えないよう、`chat` 腕・発話ジェスチャーの計算は専用モジュールへ分離する。

## スコープ境界

- **対象**: `sincromisor-frontend/src/character/runtime/`（`sincroVrmPoseComposer.ts`, `sincroVrmPoseComposerLayers.ts`）、`sincromisor-frontend/src/character/vrmCharacter/`（`vrmCharacterFrameUpdater.ts`, `characterMotionTorsoComposerLayer.ts`, `characterMotionConfig.ts`, 新設 `chat` 腕ジェスチャーモジュール）、および対応テスト。
- **対象外**: `sincro` 腕IKソルバー・`semantic` ジェスチャー意図推定、顔表情・口形。

## 実装方針

1. `chat` モードの AI 発話姿勢・腕ジェスチャー状態（予備動作・弧の軌道・位相差・フォロースルー）を計算する専用モジュールを作成する。
2. `VrmCharacterFrameUpdater` から `poseComposer.compose()` の `chatTorso`（または `chatMotion`）へ AI 発話情報を渡す。
3. `sincroVrmPoseComposerLayers.ts` で `chat` モード時の体幹・肩 AI 発話連動と腕待機・発話ジェスチャーを姿勢合成レイヤーへ組み込む。
4. 単体テストを追加し、`chat` モードで腕と体幹が滑らかに動くこと、および `sincro` 追跡優先が壊れないことを確認する。

## テスト

- 対象 Vitest（`src/character/vrmCharacter/__tests__/`、`src/character/runtime/__tests__/`、`src/character/vrmPose/__tests__/`）: 24 ファイル 100 テスト通過。
- Biome 検査（変更・新規 11 ファイル）: 通過。
- `npm run typecheck`: 変更・新規ファイルはエラー 0 件（既存の `src/features/auth/*` 4 件のみ）。
- `npm run tasks:check:structure`: `frontend-structure: inventory=30, strict=8, warnings=0, failures=0` で通過。
- コメント点検: PASS（発話ビート波形・左右選択・腕位相差と弧の軌道・モード境界のコメントを日本語で整備）。

## ドキュメント同期の要否

後続の統合・文書同期タスクで `documents/design/frontend/character/motion.md` を一括更新する。
