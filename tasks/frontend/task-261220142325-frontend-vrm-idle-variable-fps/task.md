# VRM描画の静止待機時に可変フレームレートでGPU負荷を抑える

## 背景 / 目的

フロントエンドの VRM 描画には品質プロファイル（`auto` / `low-gpu` / `full`）と 30 fps 上限（`low-gpu`）が導入されているが、会話の合間や視聴待機中など画面に変化がない時間でも一定の高フレームレート（`auto` で 60 fps、`low-gpu` で 30 fps）で Three.js の描画ループが回り続ける。ブラウザーがサーバーと同一 GPU を共有する環境では、待機時の不要な描画を抑えることで推論側へ GPU 余力を渡せる。

本タスクでは、一定時間視覚的な活動がない静止待機状態に入ったときに VRM の描画レートを段階的に下げ（例: 15 fps）、発話・表情・視線・トラッキング・カメラ操作などの変化を検知した瞬間に即座に通常レートへ復帰する可変フレームレート制御を導入する。

## 完了条件（受け入れ条件）

- [x] 静止待機判定と可変フレームレート上限を算出する独立モジュールを追加し、視覚活動が一定時間（既定 3000 ms）途絶えたときに実効フレームレート上限を待機レート（15 fps）へ下げる。
- [x] 発話（リップシンク）・表情変化・トラッキング更新・カメラ操作・ポインター/ホイール入力・表示復帰などのイベントで、次のフレームから即座に通常フレームレート上限（`auto` は無制限、`low-gpu` は 30 fps）へ復帰する。
- [x] OBS 品質固定（`isObsLocked()`）、XR 表示（`isPresentingXr` / `xrMode`）、Looking Glass 表示時には静止ダウンスロットルを適用しない。
- [x] 静止待機中の 15 fps 間引きが `VrmAdaptiveQualityPolicy` によって「GPU のフレーム落ち」と誤認されないよう、品質自動調整の計測と安全に分離する。
- [x] 変更対象ファイルがすべて 300 物理行以内（`tasks:check:frontend-structure` 通過）であり、Vitest 単体テスト・Biome・TypeScript 型検査・ビルドが通る。
- [x] [overview.md](../../../documents/design/frontend/character/overview.md) に静止待機時の可変フレームレート制御を追記する。

## 設計判断

- 待機レートは 15 fps（約 66.7 ms 間隔）とする。呼吸やまばたき程度の緩やかな待機モーションを不自然に止めずに GPU 描画回数を 1/4（`auto` 比）〜 1/2（`low-gpu` 比）へ抑えられるため。
- `VrmAdaptiveQualityPolicy` はフレーム間隔が 25 ms（40 fps 未満）を超えると品質を下げる仕様のため、静止待機モードで間引いたフレームは `quality.onAnimationFrame` のフレーム間隔計測へ渡さず、通常レートへ復帰する瞬間に評価窓をリセットする。
- `vrmScene.ts` は現在 299 行と 300 行上限に近いため、静止判定・イベント監視ロジックは新規モジュール（`vrmIdleFrameRateController.ts` 等）へ分離して構造規則を守る。

## スコープ境界

- 対象: `sincromisor-frontend/src/character/scene/` 配下のフレームレート制御・品質調停・関連イベント接続、Vitest 単体テスト、設計文書。
- 対象外: VRM シェーダーやマテリアル構造の変更、新規ユーザー設定 UI の追加、バックエンドの変更。

## 実装方針

- `sincromisor-frontend/src/character/scene/vrmIdleFrameRateController.ts`（新規）:
    - 活動タイムスタンプと静止猶予時間（既定 3000 ms）・待機 FPS（15 fps）を管理し、`markActive(nowMs)` / `resolveEffectiveMaxFps(nowMs, options)` を提供する。
    - 活動状態から静止状態へ遷移したか、および静止状態から活動状態へ復帰したかを判別できるようにする。
- `sincromisor-frontend/src/character/scene/vrmSceneIdlePause.ts`:
    - `startOrPauseSceneLoop` 内で静止待機フレームレート上限を合成し、静止間引き中は `VrmAdaptiveQualityPolicy` のフレーム落ち計測をバイパスする。静止→活動への復帰時には `VrmFrameRateLimiter.reset()` と品質計測リセットを行う。
- `sincromisor-frontend/src/character/scene/`（`vrmScene.ts` / `vrmSceneFrameExecution.ts` / `vrmCamera.ts` 等）:
    - リップシンク音声レベル・表情・トラッキング更新・カメラ操作・キャンバス上のポインター/ホイール操作を検知して `markActive()` を呼ぶ。
- `documents/design/frontend/character/overview.md`: 静止待機時の可変フレームレート制御と適用除外条件を追記する。

## テスト

- `sincromisor-frontend`:
    - `(cd sincromisor-frontend && ../node_modules/.bin/biome check ...)`
    - `npm run typecheck`
    - `npm run tasks:check:frontend-structure`
    - `npm run test`（新規単体テスト: 猶予時間経過後の 15 fps 降下、活動検知での即時復帰、OBS/XR/Looking Glass 除外、`VrmAdaptiveQualityPolicy` が 15 fps 待機で誤降格しないことの検証）
    - `npm run build`

## ドキュメント同期の要否

要。VRM 描画のフレームレート制御仕様が拡張されるため、[overview.md](../../../documents/design/frontend/character/overview.md) を同期する。

## 検証結果

- Biome (`biome check`): 変更・新規 4 ファイルすべてエラー 0・警告 0。
- `npm run typecheck`: PASS。
- `npm run build`（Vite 本番ビルド）: PASS。
- `npm run tasks:check:frontend-structure`: `strict=3, warnings=0, failures=0`（変更対象の本番ファイルはすべて 300 物理行以内）。
- Vitest:
    - 全テスト（`npm run test`）: 192 files passed / 1052 tests passed（2 files / 3 tests skipped）。
    - 新規単体テスト（`vrmIdleFrameRateController.test.ts`）: 8 passed（3000 ms 猶予後の 15 fps 降下、発話・翻訳リップシンク・VAD・表情・顔/姿勢トラッキング・累積視線移動・カメラ移動・ドラッグ/ホイール操作による即時復帰、単なるマウスホバー無視、OBS 固定・XR 提示・登録済み Looking Glass セッション・`motion-debug` 等の除外、短時間/長時間待機からの復帰時に `VrmAdaptiveQualityPolicy` が誤降格せず明示リセットされることを確認）。
- Codex 差分レビュー: P1 なし。P2 指摘 3 件（`isPresentingXr` と登録済み Looking Glass セッションへの遷移テスト、1 秒未満の短時間待機からの明示 `resetEvaluation()` 検証、しきい値定数の採用理由コメント追記）をすべて反映して再検証済み。
- コメント点検: PASS。
