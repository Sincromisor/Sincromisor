# 受信音声トラック駆動のリアルタイム口形同期（wLipSync）をキャラクター層へ追加する

## 背景 / 目的

`translate` モードの返却音声は Speech-To-Speech モデルが直接生成するため、VOICEVOX 由来のモーラ列（`telop_ch`）が存在しない。モーラに依存せずキャラクターの口を翻訳音声へ自然かつズレなく合わせるため、受信した WebRTC 音声トラックからリアルタイムに母音を推定する仕組み（`wLipSync`）をキャラクター層へ導入する。

## 完了条件（受け入れ条件）

- [x] **`wLipSync` 依存とバイナリプロファイルの導入**:
    - `sincromisor-frontend/` に `wlipsync`（MIT ライセンス）と母音推定用バイナリプロファイル（ライセンス・帰属表記を併記）を追加する。
    - AudioWorklet / WASM の配信アセットが `npm run dev` および `npm run build` の両方で欠落なく解決されるようにする。
- [x] **受信音声トラック解析と遅延補正モジュールの実装**:
    - WebRTC リモート音声トラック（`MediaStreamTrack`）を受け取り、48kHz の `AudioContext` 上で `wLipSync` ノードへ流しつつ、スピーカー出力側に約 60ms の `DelayNode` を挟んで口形解析の遅延と再生タイミングを揃えるモジュールを実装する。
    - 無音時の口閉じ維持（定常無音入力または音量しきい値による減衰）、音量調整（消音しても口形推定は継続）、および接続終了・ページ離脱時の `AudioContext` 確実解放を実装する。
    - AudioWorklet 非対応・初期化失敗時は例外で画面全体を落とさず、安全な代替動作（口閉じまたはカメラ口形継続）へフォールバックし診断ログを残す。
- [x] **キャラクター動作層（`CharacterBehaviorState` / `FaceMorphController`）との統合**:
    - `CharacterBehaviorState`・`FaceMorphController` に「音声ベース口形入力（母音重み・発話中判定）」の窓口を追加し、`translate` モードで翻訳音声が出ている間は音声ベース口形を適用する。
    - カメラ有効時は `sincro` と同様に顔・姿勢追従を維持しつつ、口形は翻訳音声側を優先する。既存の `chat` / `sincro` モードの `telop_ch` モーラ口形・カメラ口形・表情制御は変更しない。
- [x] **単体テストと設計同期**:
    - 母音重み→VRM 口形値変換、無音時の口閉じ、モード別優先順位、解放処理の単体テストを追加する。
    - [キャラクター概要](../../../documents/design/frontend/character/overview.md) と [キャラクター動作](../../../documents/design/frontend/character/motion.md) を同期する。

## 設計判断

- **音声解析のタイミング**: サーバーから届いた瞬間ではなく、ブラウザーで再生する音声ストリーム（48kHz）から直接解析し、約 60ms のスピーカー遅延を挟むことで声と口のズレを防ぐ。
- **ユーザー操作起点の AudioContext 初期化**: ブラウザーの自動再生制限に掛からないよう、接続開始操作のコンテキストで初期化できるインターフェースとする。

## スコープ境界

- 対象
    - `sincromisor-frontend/package.json`、`sincromisor-frontend/package-lock.json`
    - `sincromisor-frontend/src/character/behavior/`（`characterBehaviorTypes.ts`, `characterBehaviorStateDerivation.ts`, `faceMorphController.ts` ほか）
    - 音声ベース口形解析用の新設モジュール（例: `sincromisor-frontend/src/features/audio/` または `src/character/lipsync/`）
    - [キャラクター概要](../../../documents/design/frontend/character/overview.md)、[キャラクター動作](../../../documents/design/frontend/character/motion.md)
- 今回行わないこと
    - 翻訳用 RTC シグナリング・設定 UI・テロップ UI の追加（別タスク）
    - `chat` / `sincro` の既存 `telop_ch` モーラ口形同期の置換

## 実装方針

- `sincromisor-frontend/src/features/rtc/rtcRemoteTrackHandlers.ts` との接続点を疎結合なコールバック/アダプターにし、`chat` / `sincro` では既存の `<audio id="rtcAudio">` 経路を壊さない。
- 既存の TS/TSX 300行構造上限（[コード構造ルール](../../../documents/rules/code-structure.md)）と [TypeScript規約](../../../documents/rules/coding-ts.md)、[コメント品質](../../../documents/rules/source-comments.md) に従う。

## テスト

- 以下を実行しすべて通過した。
    - `npm --prefix sincromisor-frontend run typecheck`（通過）
    - `npm --prefix sincromisor-frontend run test`（1,008 件通過、3 件スキップ）
    - `npm --prefix sincromisor-frontend run build`（通過、`dist/wlipsync/profile.bin` と `vendor_wlipsync` チャンク出力を確認）
    - `npm run tasks:check:frontend-structure`（`failures=0`）
    - 変更対象への Biome 検査および Prettier 検査（通過）
- コメント点検: PASS

## ドキュメント同期の要否

要（[キャラクター概要](../../../documents/design/frontend/character/overview.md) および [キャラクター動作](../../../documents/design/frontend/character/motion.md) に `translate` モードの動作境界と音声ベース口形同期を追記する）。

## 関連

- 先行タスク: [リアルタイム音声翻訳（translate）の通信契約とサービス構成を確定する](../task-261219230349-translate-contracts-and-design/task.md)
- 後続タスク: [トップページ・設定UI・翻訳テロップ表示に translate 体験を追加する](../task-261219230428-frontend-translate-ui-and-telop/task.md)
