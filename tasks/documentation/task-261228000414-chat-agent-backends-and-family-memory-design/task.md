# 3種のチャットバックエンド切替と家族キャラクター長期記憶の設計・ADRを作成する

## 背景 / 目的

現行の `chat` モードは、[agent-server](../../../documents/design/backend/services/agent-server.md) の Mastra エージェント `sincromisor-character` による「特定分野に詳しいスペシャリスト」構成に固定されており、セッション横断の記憶はすべて無効化されている（[character.ts](../../../sincromisor-server/agent-server/src/mastra/agents/character.ts)）。

ユーザー要求として、既存のスペシャリスト構成を維持しつつ、対話を長期記憶して成長する「家族としてのキャラクター（複数ユーザー×1キャラクター）」と、`hermes-agent` などの外部自律エージェントを用いる「作業エージェント」の 3 つの顔を、デプロイ時に切り替えられる構成へ発展させたい。

後続の複数実装タスクで契約・データモデル・設定キーが食い違わないよう、本タスクで全体設計と ADR を確定する。

## 完了条件（受け入れ条件）

- [x] `documents/design/decisions/` に ADR を追加し、3種のチャットバックエンド（`specialist` / `family` / `worker`）の責務分離、既定値（`specialist` 維持）、デプロイ時の切替方針、および Mastra 継続と記憶層分離の判断根拠を記録している。
- [x] 家族キャラクターの長期記憶設計を `documents/design/backend/services/`（新規文書または [agent-server.md](../../../documents/design/backend/services/agent-server.md) からの分割構成）へ整理し、以下を明文化している。
    - 4層構造（人格の核・家族共有記憶・メンバープロフィールと関係性・エピソード記憶と自己成長メモ）の LibSQL データモデルと、家族前提のゆるやかな共有方針。
    - 同期パス（読み取り専用の予算内プロンプト注入）と非同期パス（確定済み会話ログに対するセッション終了/アイドル時の自律的な追加・更新・整理）の分離、および既存の [streamMemory.ts](../../../sincromisor-server/agent-server/src/mastra/streamMemory.ts)（発話取消・投機的生成保護）との整合。
    - 既定の最小構成（`gemma-4-E2B-it` / `4096` コンテキスト / `--parallel 1`）を崩さないコンテキスト予算制御、小型モデル出力失敗時の安全フォールバック、および会話用 LLM と記憶統合用 LLM（大型ローカルモデル・外部 OpenAI 互換 API を含む）の独立設定方針。
    - 管理者ロールによる記憶メンテナンス（閲覧・検索・編集・削除・メンバー情報管理）の責務境界と HTTP API 契約の概要。
- [x] デプロイ時のバックエンド切替設定（`SINCRO_CHAT_BACKEND` 等の環境変数名、供給元、消費先、`examples/compose.env` / Compose / `text-processor` / `agent-server` の正本対応）と、`worker` バックエンド（`hermes-agent` 等の OpenAI 互換ストリーミング・`stream_tool_progress: false`・投機的生成無効化）の接続境界を定義している。
- [x] 後続の Passkey 認証・ユーザー管理導入で手戻りを防ぐため、不変の `user_id` とロール（`admin` / `member` / `guest`）の識別子設計、認証導入前の既定ユーザー動作、および将来の `sincro-rtc` → `text-processor` → `agent-server` 伝播経路を定義している。
- [x] [設計索引](../../../documents/design/index.md)、[agent-server.md](../../../documents/design/backend/services/agent-server.md)、[text-processor.md](../../../documents/design/backend/services/text-processor.md)、[compose.md](../../../documents/design/infrastructure/compose.md) から新規文書・ADR へ辿れる状態に同期している。

## 設計判断

- 既定のデプロイ動作は現行の `specialist`（`full,chat` + `gemma-4-E2B-it` + `sincromisor-character`）を維持し、`docker compose up` のみで動作する最小構成を崩さない。
- 家族キャラクターは複数ユーザーを「完全な他人」として隔離せず、家族・仲間として共有する記憶を前提とする。個人情報保護の厳格な隔離機構は設けないが、将来のロール導入に備えて `user_id` 紐付けと管理者メンテナンス境界はデータモデル上で明確に分ける。
- 記憶の追加・編集・削除はエージェントの非同期自律統合を主軸としつつ、小型モデルでの誤記憶・取りこぼしを補う管理者メンテナンス経路を標準要件に含める。
- 記憶ロジックは `agent-server` 側へ閉じ込め、`text-processor` はバックエンド切替と音声パイプライン変換の責務に留める。
- 認証・ユーザー管理の本実装は後続タスク（[Passkey認証とユーザー・ロール管理の統合設計](../task-261228000424-passkey-user-auth-and-role-design/task.md)）へ分離し、本タスクでは記憶・通信境界で必要な識別子契約のみ確定する。

## スコープ境界

- **対象**:
    - `documents/design/decisions/ADR-<YYMMDD>-*.md` の新規作成
    - 家族キャラクター記憶・3バックエンド切替に関する設計文書の作成・更新
    - `documents/design/index.md`、`agent-server.md`、`text-processor.md`、`compose.md` の参照同期
- **非対象**:
    - `agent-server`、`text-processor`、`sincro-rtc`、Compose 定義、フロントエンドの本番コード変更
    - Passkey 認証・ユーザー管理の詳細仕様と実装

## 実装方針

- [文書運用ガイド](../../../documents/design/documentation-guide.md) と既存の ADR 形式（[ADR-261214](../../../documents/design/decisions/ADR-261214-japanese-analyzer.md) 等）に従って ADR と設計文書を作成する。
- 既存の [audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)（`ChatMessage.speaker_id` 等）、[agent-server.md](../../../documents/design/backend/services/agent-server.md)、[text-processor.md](../../../documents/design/backend/services/text-processor.md) の契約と整合させ、既存契約を変更する箇所があれば破壊的変更の影響範囲を明示する。
- 後続の実装タスク群がこの設計文書を正本として独立実装できるよう、環境変数名・テーブル責務・API 経路・フォールバック条件に曖昧さを残さない。

## テスト

リポジトリルートで次を実行する。

```sh
node_modules/.bin/prettier --check <作成・変更したMarkdownファイル...>
npm run check:md
npm run tasks:fixlinks -- --check
```

## ドキュメント同期の要否

要（本タスク自体が設計・ADR の作成であり、`documents/design/index.md` および影響するサービス設計・インフラ設計文書を同期する）。

## 関連

- 後続タスク:
    - [agent-server家族長期記憶ストア](../../backend/task-261228000424-agent-server-family-memory-store/task.md)
    - [text-processorチャットバックエンド切替](../../backend/task-261228000424-text-processor-chat-backend-switching/task.md)
    - [Passkey認証とユーザー・ロール管理の統合設計](../task-261228000424-passkey-user-auth-and-role-design/task.md)

## 確認結果

- [ADR-261228](../../../documents/design/decisions/ADR-261228-chat-agent-backends-and-family-memory.md) と [家族長期記憶と3種のチャットバックエンド](../../../documents/design/backend/services/family-memory-and-chat-backends.md) を作成し、[設計索引](../../../documents/design/index.md)、[agent-server.md](../../../documents/design/backend/services/agent-server.md)、[text-processor.md](../../../documents/design/backend/services/text-processor.md)、[compose.md](../../../documents/design/infrastructure/compose.md) へ参照導線を同期した。
- `node_modules/.bin/prettier --check`（変更・作成 6 文書）: 通過。
- `npm run check:md`（212 件）: 通過。
- `npm run tasks:fixlinks -- --check`: 通過（リンク切れ 0 件）。
- 作成・変更した設計文書内の相対リンク実在確認: 通過（欠損 0 件）。
