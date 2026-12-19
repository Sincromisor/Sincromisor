# フロントエンドに声色見本生成・プリセット音声と translate RTC契約を実装する

## 背景 / 目的

UI 実装に先立ち、フロントエンド側のデータ変換層と RTC 通信層を `translate` モードへ対応させる。具体的には、利用者が選択した声色（自分の声・同梱プリセット・任意の音声ファイル）を契約形式（16kHz モノラル 16bit PCM / Base64）へ安全に変換・永続化する処理と、[フロントエンドのRTC契約](../../../documents/design/contracts/frontend-rtc.md) の `translate` 拡張（`config.json`、初回 Offer、翻訳テロップ・状態イベント）を実装する。

## 完了条件（受け入れ条件）

- [x] **同梱プリセット音声素材の整備**:
    - 合成音声由来のプリセット声色（「女性の声」「男性の声」、16kHz モノラル 16bit WAV・10秒）を配信アセットへ配置し、出どころ・生成条件・SHA-256・ライセンス注記を同梱 README に明記する（実在人物の録音や再配布条件が不明な OS 読み上げ音声は使用しない）。
- [x] **ユーザー音声見本の変換・検証・永続化モジュール**:
    - 任意の音声ファイル（WAV / MP3 等）をブラウザー内でデコードし、先頭最大 10 秒をモノラル合成・16kHz リサンプル・16bit リトルエンディアン PCM・Base64 化する処理を実装する。
    - 1 秒未満または実質無音の音声を明示的なエラーで拒否し、ファイル名や音声内容を診断ログへ送出しない。
    - 選択したカスタム見本音声をブラウザー保存領域（IndexedDB 等）へ保持・復元・削除でき、既存の[全設定の初期化](../../../documents/design/frontend/setting-and-debug-ui/settings-design.md#全設定の初期化)（`userStorageReset`）でも確実に削除されるようにする。
- [x] **RTC 境界スキーマ・ネゴシエーション・会話状態の `translate` 対応**:
    - `src/features/rtc/rtcBoundarySchema.ts` で `conversationModes` に `"translate"` を受理し、未提供時の案内文を追加する。
    - `src/features/rtc/rtcNegotiation.ts`・`rtcTalkClient.ts` 等で `talkMode === "translate"` の初回 Offer に翻訳方向・声色パラメータを載せ、更新 Offer（ICE 再起動）では見本を再送せず維持する。
    - `text_ch` 経由の翻訳テロップ増分（日本語および英語スペース区切り言語の自然な連結）を `TalkManager` / `TalkTelopSegmentBuffer` / `ChatMessageService` へ流し、状態イベント（`ready`、`late`、`done`、`error`）と話し終え通知（`finish`）を購読可能な形で公開する。
- [x] **単体テストの追加**:
    - 音声変換（1秒未満拒否、無音拒否、10秒切り出し、ステレオ→モノラル平均、PCM 変換境界）、Zod スキーマ検証、Offer 構築、翻訳テロップ増分連結・状態遷移の単体テストを追加する。

## 設計判断

- **ブラウザー側での前処理完結**: サーバー側へ未加工の任意音声コンテナ（MP3 等）を送って FFmpeg 復号させず、ブラウザーの Web Audio API で 16kHz モノラル 16bit PCM（最大 10 秒）へ正規化してから送ることで、サーバー側の攻撃面と負荷を抑える。
- **既存モードの非影響**: `chat` / `sincro` / `echo` / `playback` の Offer スキーマ、DataChannel 処理、履歴表示の挙動は変更しない。

## スコープ境界

- 対象
    - `sincromisor-frontend/src/features/rtc/`
    - `sincromisor-frontend/src/features/conversation/talk/`、`chat/`
    - 声色見本変換・永続化の新設モジュールとプリセット音声アセット
    - `sincromisor-frontend/src/shared/storage/userStorageReset.ts`（初期化対象の追加）
- 今回行わないこと
    - トップページや設定画面の React UI コンポーネント実装（次タスク）
    - Go `sincro-rtc` や Python `speech-translator` の変更

## 実装方針

- 既存の `rtcBoundarySchema.ts`・`rtcNegotiation.ts`・`TalkManager` の責務分離を維持し、ファイルが 300 行を超えないよう翻訳固有ロジックは専用モジュールへ切り出す。
- [TypeScript規約](../../../documents/rules/coding-ts.md)、[コード構造ルール](../../../documents/rules/code-structure.md)、[コメント品質](../../../documents/rules/source-comments.md) に従う。

## テスト

- リポジトリルートまたは `sincromisor-frontend/` で以下を実行し通過すること。
    - `npm --prefix sincromisor-frontend run typecheck`
    - `npm --prefix sincromisor-frontend run test`（追加・影響テスト）
    - `npm run tasks:check:frontend-structure`
    - 変更対象への Biome 検査

## ドキュメント同期の要否

要（プリセット音声の出典・ライセンス README を新規追加し、[全設定の初期化](../../../documents/design/frontend/setting-and-debug-ui/settings-design.md#全設定の初期化) にカスタム声色見本の削除対象を同期する）。

## 関連

- 先行タスク: [リアルタイム音声翻訳（translate）の通信契約とサービス構成を確定する](../task-261219230349-translate-contracts-and-design/task.md)
- 後続タスク: [トップページ・設定UI・翻訳テロップ表示に translate 体験を追加する](../task-261219230428-frontend-translate-ui-and-telop/task.md)

## 実装確認結果

- 型チェック成功。
- Vitest 全体で 1,019 件成功、3 件スキップ。音声変換、プリセット実ファイル、保存・復元・削除、全設定初期化、翻訳イベント、初回・更新 Offer、テロップと状態遷移を確認した。
- フロントエンド構造検査は失敗 0 件。新設 TypeScript ファイルはいずれも 300 行以内。変更した `rtcTalkClient.ts` は既存の構造上限例外により受理された（577 行）。
- 変更対象の Biome と Prettier 検査は成功。Biome 設定の既存の非推奨通知あり。
- プリセット2件の SHA-256 は README 記載値と一致し、変換結果も各 WAV の PCM データと一致した。
- IndexedDB は単体テストでトランザクションを模擬した。実ブラウザー上の MP3 デコードと翻訳セッションの実接続は未確認。
