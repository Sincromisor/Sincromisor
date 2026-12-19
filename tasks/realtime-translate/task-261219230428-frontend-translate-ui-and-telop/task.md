# トップページ・設定UI・翻訳テロップ表示に translate 体験を追加する

## 背景 / 目的

[音声ベース口形同期](../task-261219230414-frontend-audio-lipsync/task.md) と [声色見本・translate RTC契約](../task-261219230419-frontend-translate-voice-and-rtc/task.md) をフロントエンドの利用者画面へ統合する。利用者がトップページや設定画面から `chat` / `sincro` と並んで `translate`（リアルタイム音声翻訳）を選択でき、翻訳方向・声色設定、音声に同期した翻訳テロップ、遅延状態、および適切な終了操作を使えるようにする。

## 完了条件（受け入れ条件）

- [x] **トップページと起動導線の拡張**:
    - `src/pages/main/` に `translate` 体験の選択肢（ラジオボタン・紹介カード）を追加し、`/simple-vrm/?talkMode=translate` へ直接遷移できるようにする。
    - `src/pages/simpleVrm/mainVrm.ts` 等の起動初期化で `?talkMode=translate` を既知の会話モードとして受理し、保存設定・URL 優先・OBS 自動開始の既存規則を維持する。
- [x] **起動前設定・常設設定 UI への翻訳設定追加**:
    - `src/app/settings/`・`src/features/settings/` に `translate` モード選択と、`translate` 選択時のみ表示する翻訳設定項目を追加する。
        - 翻訳方向（`ja2en`, `en2ja`, `ja2ja`, `en2en`）
        - 声色選択（自分の声 / 女性の声 / 男性の声 / 用意した声［ファイル選択・エラー案内・クリア］）
    - `config.json` の `conversationModes` に `"translate"` が含まれない配置では、未提供理由を明示して開始を抑止し、利用可能なモードへ選び直せるようにする。
    - 開始前モーダル「データの扱いについて」（`startupMediaNotice.tsx`）に、`translate` 選択時の音声・見本音声（先頭10秒）の扱いと誤訳の注意を簡潔に反映する。
- [x] **翻訳稼働中 UI・テロップ・音声口形接続**:
    - `translate` 接続時に受信音声トラックを音声ベース口形同期（`wLipSync`）へ接続し、カメラ有効時は顔・姿勢追従と両立させる。
    - 翻訳後テロップが既存テロップ表示領域および会話履歴へ音声同期タイミングで描画されるようにする。
    - 翻訳遅延通知（`late=true`）時の控えめな状態表示と、話し終えて残りの訳を受け取ってから終了する操作（`finish` → `done`）および即時終了を画面から行えるようにする。
- [x] **設計文書の同期とビルド確認**:
    - [ページ構成](../../../documents/design/frontend/pages.md) と [設定UIとデバッグUI](../../../documents/design/frontend/setting-and-debug-ui/README.md)（および関連設定項目一覧・設計文書）を更新する。
    - `npm --prefix sincromisor-frontend run build` が成功し、既存ページ（`chat` / `sincro` / `echo` / `playback`）の UI・テストが回帰しないことを確認する。

## 設計判断

- **UI 設計基準**: [Web UI・UX設計原則](../../../documents/rules/web-ui-ux.md) に従い、過度な説明コピーや装飾を増やさず既存の起動前設定・常設設定・ツールメニューの設計言語に合わせる。
- **OBS 透過表示との両立**: 翻訳テロップとキャラクター描画が既存の OBS 透過シーン・CSS 規則を壊さないようにする。

## スコープ境界

- 対象
    - `sincromisor-frontend/src/pages/main/`、`src/pages/simpleVrm/`（および共通 bootstrap 対象ページ）
    - `sincromisor-frontend/src/app/settings/`、`src/app/controller/`、`src/app/bootstrap/`
    - `sincromisor-frontend/src/features/settings/`、`src/features/dialog/`、`src/features/conversation/`
    - `documents/design/frontend/pages.md`、`documents/design/frontend/setting-and-debug-ui/`
- 今回行わないこと
    - 別ウィンドウの視聴者配信画面や画面共有プレゼンテーションモードの追加
    - サーバー側の変更（別タスク）

## 実装方針

- 既存の設定スキーマ（`sincroAppSettingsDocument.ts`）と React 設定パネルのパターンに従い、`translate` 固有フィールドは専用セクションへ分離して 300 行構造上限を守る。
- コンポーネント単体テストと設定復元・初期化テストを追加する。

## テスト

- リポジトリルートまたは `sincromisor-frontend/` で以下を実行し通過すること。
    - `npm --prefix sincromisor-frontend run typecheck`
    - `npm --prefix sincromisor-frontend run build`
    - `npm --prefix sincromisor-frontend run test`
    - `npm run tasks:check:frontend-structure`
    - 変更した Markdown の Prettier および `npm run tasks:fixlinks -- --check`

## ドキュメント同期の要否

要（[ページ構成](../../../documents/design/frontend/pages.md) および `documents/design/frontend/setting-and-debug-ui/` 配下の設定設計・項目一覧へ `translate` モードと翻訳設定項目を同期する）。

## 関連

- 先行タスク:
    - [受信音声トラック駆動のリアルタイム口形同期（wLipSync）をキャラクター層へ追加する](../task-261219230414-frontend-audio-lipsync/task.md)
    - [フロントエンドに声色見本生成・プリセット音声と translate RTC契約を実装する](../task-261219230419-frontend-translate-voice-and-rtc/task.md)
- 後続タスク: [translate モードの結合検証（疑似エンジンおよび実モデルによる翻訳・声色・テロップ・口形確認）](../task-261219230441-translate-e2e-verification/task.md)

## 実装時の確認結果

- フロントエンドの型検査、ビルド、単体テストが成功した。単体テストは1029件成功、3件スキップ。
- フロントエンド構造検査は `failures=0`。既存上限例外の警告が1件ある。
- 変更対象のBiome検査、変更した設計文書のPrettier検査、タスクのリンク検査が成功した。Biomeには起動初期化およびそのテストの認知的複雑度について警告が3件残る。Viteにはチャンクサイズの警告がある。
- 訳文はRTC契約に従って受信時に表示する。完了通知後は200ms待って体験を終了する。
- 実モデルおよびブラウザー上の結合検証は未実施。タスクの状態更新とコミットは親エージェントが担当する。
