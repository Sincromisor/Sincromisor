# 待機・体幹・脚モーションの有機化（パーリンノイズ・位相差・重心）

## 背景 / 目的

現状の待機・体幹・脚モーションは、[characterMotionConfig.ts](../../../sincromisor-frontend/src/character/vrmCharacter/characterMotionConfig.ts) の固定周期 `sineWave` のみで駆動されており、長時間表示すると同じ周期の反復に見えやすい。また、

- [characterMotionTorsoComposerLayer.ts](../../../sincromisor-frontend/src/character/vrmCharacter/characterMotionTorsoComposerLayer.ts) の `chatTorsoOffsets` では `spine`/`chest`/`upperChest` が同位相の比例配分で動き、`sideWave` も `0` 固定となっている。
- [chatListeningPosture.ts](../../../sincromisor-frontend/src/character/behavior/chatListeningPosture.ts) のうなずきは単純な対称 `sin^2` であり、予備動作（Anticipation）がない。
- [legBoneController.ts](../../../sincromisor-frontend/src/character/vrmCharacter/legBoneController.ts) は右脚のみを固定サイン波で揺らしており、[characterRootStabilizer.ts](../../../sincromisor-frontend/src/character/vrmCharacter/characterRootStabilizer.ts) は `hips` 位置を完全固定しているため重心の自然な上下・傾きが出ない。

これらに連続ノイズ（1Dパーリン/勾配ノイズ）、体幹〜肩の位相差伝播、うなずき予備動作、微細な重心マイクロバウンスを導入する。

## 完了条件（受け入れ条件）

- [x] 決定的で軽量な 1D パーリン（勾配）ノイズ / fBm モジュールを追加し、呼吸の微細な揺らぎと体幹の左右・前後重心揺れ（`sideWave` を含む）が固定周期の反復にならないようにする。
- [x] `chatTorsoOffsets` において `spine` → `chest` → `upperChest` → `leftShoulder`/`rightShoulder` へ位相差を付けた呼吸・揺れの伝播を実装し、体幹プロファイル配分と欠損ボーンフォールバックを維持する。
- [x] `ChatListeningPosture` のうなずきに微小な予備動作（直前のわずかな上向きプレディップ）と非対称カーブ（素早く頷きゆっくり戻る）を導入する。
- [x] `LegBoneController` がノイズ連動の自然な重心揺らぎを反映し、`CharacterRootStabilizer` / `VrmCharacterFrameUpdater` が `chat` モード時に呼吸・うなずきと連動する数ミリ単位の `hips` Y軸マイクロバウンスを安全に適用できる（`sincro` 追跡時やモデル交換時の安定性を損なわない）。
- [x] 既存および新規の Vitest 単体テスト、Biome 検査、型チェック、`npm run tasks:check:structure` が通過する。

## 設計判断

- 1D パーリンノイズは外部依存を増やさず純粋な決定論的関数として実装し、仮想時刻テストで再現可能にする。
- マイクロバウンスのオフセットは `CharacterRootStabilizer.update()` への任意オフセット引数（既定0）とし、腰の基準位置・初期回転の復元責務を壊さない。
- `sincro` / `translate` 追跡時の姿勢合成契約は変更しない。

## スコープ境界

- **対象**: `sincromisor-frontend/src/character/vrmCharacter/`（ノイズモジュール新設、`characterMotionConfig.ts`, `characterMotionTorsoComposerLayer.ts`, `legBoneController.ts`, `characterRootStabilizer.ts`, `vrmCharacterFrameUpdater.ts`）、`sincromisor-frontend/src/character/behavior/chatListeningPosture.ts`、および対応テスト。
- **対象外**: `chat` モードの腕待機揺れ・発話ジェスチャー統合（後続タスク）、まばたき・視線・頭部（別タスク）。

## 実装方針

1. 決定論的な 1D パーリンノイズ / 多オクターブ揺らぎ関数モジュールを実装し、単体テストで連続性・範囲・非周期性を確認する。
2. `chatTorsoOffsets` にノイズ駆動の重心揺れ・呼吸ゆらぎ・部位間の位相差伝播を組み込む。
3. `ChatListeningPosture` のうなずき波形を予備動作＋非対称カーブへ更新する。
4. `LegBoneController` と `CharacterRootStabilizer`（および `VrmCharacterFrameUpdater` の `chat` 経路）へノイズ連動と数ミリ単位の `hips` マイクロバウンスを接続し、テストを追加する。

## テスト

- 対象 Vitest（`src/character/vrmCharacter/__tests__/`、`src/character/behavior/__tests__/chatListeningPosture.test.ts`、`src/character/runtime/__tests__/`）: 20 ファイル 77 テスト通過。
- Biome 検査（変更・新規 16 ファイル）: 通過。
- `npm run typecheck`: 変更・新規ファイルはエラー 0 件（既存の `src/features/auth/*` 4 件のみ）。
- `npm run tasks:check:structure`: `frontend-structure: inventory=30, strict=10, warnings=0, failures=0` で通過（`characterMotionTorsoComposerLayer.ts` を 406 行 → 171 行へ整理）。
- コメント点検: PASS（ノイズ・体幹位相差・うなずき予備動作・腰マイクロバウンスの契約と定数根拠を日本語コメントで整備）。

## ドキュメント同期の要否

後続の統合・文書同期タスクで `documents/design/frontend/character/motion.md` を一括更新する。
