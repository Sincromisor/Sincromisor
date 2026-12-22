# サーバー同居環境向けにMediaPipeのCPU委譲とVRM省GPU描画設定を追加する

## 背景 / 目的

同一ホストでバックエンド（音声認識・LLM・音声翻訳）とブラウザーを併用する環境では、フロントエンドの 3D 描画と MediaPipe 推論がバックエンドの CUDA 推論と同じ GPU の計算キュー・VRAM を奪い合う。

現状、フロントエンドの MediaPipe トラッカー群（[sincroFaceTracker.ts](../../../sincromisor-frontend/src/features/gaze/faceTracking/sincroFaceTracker.ts)、[sincroPoseTracker.ts](../../../sincromisor-frontend/src/features/gaze/poseTracking/sincroPoseTracker.ts)、[sincroHandTracker.ts](../../../sincromisor-frontend/src/features/gaze/handTracking/sincroHandTracker.ts)、[sincroGestureTracker.ts](../../../sincromisor-frontend/src/features/gaze/gestureTracking/sincroGestureTracker.ts)、[characterGaze.ts](../../../sincromisor-frontend/src/features/gaze/characterGaze/characterGaze.ts)）は Firefox 以外で無条件に `delegate: "GPU"` を使用し、VRM 描画も 60 fps 基準・シャドウマップ `2048×2048`（[vrmLight.ts](../../../sincromisor-frontend/src/character/scene/vrmLight.ts)）で動作する。

クライアント端末の CPU / GPU 構成は利用環境によって異なるため、通常の利用体験や既存の自動品質制御・OBS 固定契約を維持したまま、サーバー同居環境や GPU 負荷を抑えたい端末で **MediaPipe の CPU 委譲** と **VRM の省 GPU 描画（フレームレート上限 30 fps・影抑制・解像度抑制）** を柔軟に選択できる設定を追加する。

## 完了条件（受け入れ条件）

- [x] **MediaPipe 推論委譲（delegate）の選択機能**:
    - MediaPipe を使う全トラッカー（Face / Pose / Hand / Gesture / Gaze）で、委譲先設定 `auto`（既定、現行の Firefox のみ CPU / その他 GPU）/ `cpu`（WASM・XNNPACK 固定）/ `gpu` を共通の設定口から切り替えられる。
    - `cpu` 選択時は Chrome / Edge 等でも `delegate: "CPU"` で初期化され、WebGL 推論による GPU 競合を回避できる。設定変更時は既存トラッカーを安全に再初期化または次回開始時反映（挙動を UI 上で明示）し、GPU リソースをリークさせない。
- [x] **VRM 省 GPU 描画プリセットの追加**:
    - 既存の品質制御（[vrmAdaptiveQualityTiers.ts](../../../sincromisor-frontend/src/character/scene/vrmAdaptiveQualityTiers.ts)、[vrmAdaptiveQuality.ts](../../../sincromisor-frontend/src/character/scene/vrmAdaptiveQuality.ts)、[vrmScene.ts](../../../sincromisor-frontend/src/character/scene/vrmScene.ts)）を拡張し、30 fps 上限・低解像度・衣服輪郭省略・落ち影無効（またはシャドウマップ縮小）を組み合わせた省 GPU モードを利用者が選択できるようにする。
    - 既定の `"auto"` 品質制御、および OBS ブラウザーソース／OBS 透過シーンでの `full` 固定契約は維持する。
- [x] **設定 UI・永続化とテスト**:
    - 設定ダイアログ等から MediaPipe 委譲先と VRM 省 GPU モードを選択・永続化でき、設定値は既知の許容値のみ受理する。
    - 単体テスト（delegate 選択分岐、30 fps 描画間引きと品質段階適用、OBS 固定維持、設定保存・復元）を追加し、変更対象の Biome・型検査・構造検査・単体テスト・ビルドを通過する。
- [x] **設計文書の同期**:
    - [overview.md](../../../documents/design/frontend/character/overview.md) および [tracking.md](../../../documents/design/frontend/character/tracking.md) に MediaPipe 委譲設定と省 GPU 描画モードの仕様・使い分けを同期する。

## 設計判断

- **クライアント側の既定値は既存体験を維持**: サーバーサイドと異なり、ブラウザー側はサーバーと別端末（ノート PC 等）で動く場合も多いため、フロントエンドの既定値は `auto`（現行挙動）を維持し、サーバー同居環境や GPU 優先度調整が必要な利用者が柔軟に CPU 委譲・省 GPU 描画へ切り替えられる設計とする。
- **OBS 契約の非破壊**: OBS 出力時の品質固定（`full`・実 DPR 維持・自動低下無効）は省 GPU モードでも上書きしない。
- **既存品質制御基盤の再利用**: VRM 側の描画解像度・輪郭線・落ち影の切り替えは既存の `VrmAdaptiveQualityPolicy` / `VrmQualityTierProfile` の枠組みへ統合し、別系統の状態機械を増やさない。

## スコープ境界

- 対象
    - `sincromisor-frontend/src/features/gaze/` 配下の MediaPipe delegate 解決と設定受け渡し
    - `sincromisor-frontend/src/character/scene/` 配下の品質プロファイル・フレーム間隔上限（30 fps）制御
    - `sincromisor-frontend/src/features/dialog/` 等の設定 UI・永続化ストアと関連テスト
    - `documents/design/frontend/character/overview.md`、`documents/design/frontend/character/tracking.md`
- 今回行わないこと
    - バックエンドの CUDA 設定変更
    - Three.js の `WebGPURenderer` 初期化時 `antialias` の動的再構築（キャンバス再生成に伴う負荷・状態リセットを避け、まずは 30 fps 制限・解像度・輪郭・影抑制で効果を得る）
    - Looking Glass / XR 提示中のフレームレート強制制限

## 実装方針

- MediaPipe delegate 解決ロジックが各トラッカーに重複している（`navigator.userAgent.toLowerCase().includes("firefox") ? "CPU" : "GPU"`）ため、共通ヘルパーへ集約し、設定値（`auto` / `cpu` / `gpu`）を受け取って決定する。
- VRM の 30 fps 上限は `requestAnimationFrame` ループ内で前回描画時刻との経過時間判定（例: 約 33.3 ms 未満のフレームを描画スキップ）により実装し、XR 提示中および OBS 固定時はスキップしない。
- UI 変更時は [Web UI・UX設計原則](../../../documents/rules/web-ui-ux.md) とフロントエンド構造上限（300 行規則）に従う。

## テスト

- 対象ファイルの Biome 検査、型検査（`npm run typecheck`）、構造検査（`npm run tasks:check:frontend-structure`）、対象 Vitest 単体テスト、フロントエンドビルド（`npm run build`）。
- ブラウザー上で省 GPU モード適用時のフレーム間隔（約 30 fps 相当）・落ち影無効・MediaPipe CPU 委譲設定での動作を確認する。

## ドキュメント同期の要否

要。MediaPipe 委譲設定と VRM 省 GPU 描画モードの仕様・OBS 例外を [overview.md](../../../documents/design/frontend/character/overview.md) および [tracking.md](../../../documents/design/frontend/character/tracking.md) へ同期する。

## 確認結果

- 静的検査・型検査・構造検査・単体テスト・ビルド:
    - 変更対象ファイルの Biome 検査: PASS（エラー 0）
    - `npm run typecheck`: PASS
    - `npm run tasks:check:frontend-structure`: PASS（failures=0、300 行超の総件数 35 → 33 に減少）
    - `npm run test`（全 Vitest スイート、新規テスト `mediaPipeDelegate.test.ts`・`vrmLowGpuQuality.test.ts`・`lowGpuSettingsPersistence.test.ts` を含む）: PASS（191 ファイル通過・2 スキップ、1046 件通過・3 スキップ）
    - `npm run build`: PASS
    - Markdown 整形・リンク検査（`npm run tasks:done` 含む）: PASS
    - コメント点検: PASS（codex レビュー指摘の MediaPipe 非同期初期化の世代管理と後着破棄、委譲先変更時の未使用モデル一括解放、62 Hz 環境を含む長期平均 30 fps 以下制限、同値設定再適用時の不要リセット防止、XR/OBS の説明文と無効理由明示、起動モック追従、`SincroAppSettingsPersistence` 保存・復元テストを反映済み）
- 未実行事項:
    - 実ブラウザー上での視覚・フレーム間隔の対話確認は未実行（30 fps 間引き・62 Hz 長期平均上限・XR/OBS 除外・MediaPipe 世代解放・`localStorage` 永続化を自動テストで確認済み）。
