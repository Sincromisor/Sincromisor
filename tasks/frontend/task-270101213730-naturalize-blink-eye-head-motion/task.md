# まばたき・視線・頭部の自然化（指数分布・目先行・多段一次遅れ）

## 背景 / 目的

現状のまばたき・視線・頭部制御には、機械的な動きに見えやすい要因が残っている。

- [eyeBlinkController.ts](../../../sincromisor-frontend/src/character/behavior/eyeBlinkController.ts) のまばたき間隔は一様分布であり、連続まばたきや自然な間のばらつきが出ない。開閉波形も線形三角波で硬い。
- [headBoneController.ts](../../../sincromisor-frontend/src/character/behavior/headBoneController.ts) は `chat` モードで `neck` ボーン1本のみを回転させており、カメラ未追跡時は水平回転が一次遅れなしで直接代入され、垂直回転もフレームレート依存の平均 `(x + rx) / 2` になっている。
- [eyeBehaviorTarget.ts](../../../sincromisor-frontend/src/character/behavior/eyeBehaviorTarget.ts) の思考時視線外しは毎回同一座標に固定されており、発話ビートも単純な対称サイン波と機械的な左右交互反転のみである。

これらを見直し、指数分布＋非対称開閉まばたき、目先行＋頭・首の多段一次遅れ追従、および省電力 15fps 待機との整合を実現する。

## 完了条件（受け入れ条件）

- [x] `EyeBlinkController` が指数分布に基づく間隔（状態別平均レート＋最小/最大クランプ）と低確率のダブルブリンク、および速く閉じて滑らかに開く非対称イージング開閉カーブで動作し、大きな視線移動時に確率的にまばたきを誘発できる。
- [x] `EyeBehaviorController` と `eyeBehaviorTarget.ts` が高速な眼球サッカード応答と思考時視線外しの方向バリエーションを持ち、既存の `chat` / `sincro` の責務境界を維持する。
- [x] `HeadBoneController` がカメラ未追跡時を含め全経路で `deltaMs` ベースの一次遅れ追従へ統一され、`chat` モードでも `head` と `neck` へ角度を分配し目先行→頭→首の遅延追従を行う（欠損ボーン時はフォールバック）。発話ビートも非対称カーブと自然な方向変化を持つ。
- [x] 静止待機 15fps 制御（`vrmIdleFrameRateController.ts`）と矛盾せず、待機中のまばたきや視線遷移が破綻しない設計・調整（または一時解除/持続時間配慮）が入っている。
- [x] 既存および新規の Vitest 単体テスト、Biome 検査、型チェック、`npm run tasks:check:structure` が通過する。

## 設計判断

- 乱数や時間依存はテスト容易性のため純粋関数・オプション注入可能（既定は `Math.random`）とし、外部通信契約・保存設定は変更しない。
- `sincro` モードの `applySincroFaceMotion` の所有権と既存挙動は維持する。
- 1ファイル300行上限を守るため、波形・分布計算は必要に応じて専用モジュールへ分離する。

## スコープ境界

- **対象**: `sincromisor-frontend/src/character/behavior/`（`eyeBlinkController.ts`, `eyeBehaviorController.ts`, `eyeBehaviorTarget.ts`, `eyeBehaviorValues.ts`, `headBoneController.ts` および関連テスト）、必要に応じ `vrmIdleFrameRateController.ts` との連携点。
- **対象外**: 感情表情プリセット（別タスク）、体幹・腕の姿勢合成（別タスク）、`sincro` 顔リターゲット（別タスク）、設計文書の一括同期（最終タスク）。

## 実装方針

1. まばたきの指数分布サンプリング・ダブルブリンク状態・非対称開閉カーブ・サッカード誘発を実装する。
2. 視線のサッカード時定数調整と思考時視線外しの方向バリエーションを実装する。
3. `HeadBoneController` の `chat` 経路を `head` / `neck` 多段一次遅れへ刷新し、カメラ未追跡時の直接代入とフレームレート依存平均を排除する。
4. 待機 15fps 時のまばたき描画の破綻を防ぐ連携または持続時間配慮を行い、単体テストを追加する。

## テスト

- 対象 Vitest（`src/character/behavior/__tests__/`、`src/character/scene/__tests__/vrmIdleFrameRateController.test.ts`、`src/character/vrmCharacter/__tests__/`）: 15 ファイル 64 テスト通過。
- Biome 検査（変更・新規 11 ファイル）: 通過。
- `npm run typecheck`: 変更・新規ファイルはエラー 0 件（既存の未導入パッケージ `@simplewebauthn/browser` による `src/features/auth/*` のエラー 4 件のみ）。
- `npm run tasks:check:structure`: `frontend-structure: strict=8, warnings=0, failures=0` で通過。
- コメント点検: PASS（新規純粋計算モジュールと更新した制御器・定数へ日本語 TSDoc・しきい値根拠コメントを整備）。

## ドキュメント同期の要否

後続の統合・文書同期タスクで `documents/design/frontend/character/motion.md` を一括更新する。
