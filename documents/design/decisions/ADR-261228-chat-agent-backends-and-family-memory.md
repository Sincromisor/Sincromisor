# ADR-261228 3種のチャットバックエンド切替と家族キャラクター長期記憶

## 状態

採用・実装済み。既定の `chat` 構成は `specialist`（Mastra `sincromisor-character`、`gemma-4-E2B-it`）を維持する。3種のバックエンド切替、家族長期記憶・非同期統合・管理APIは実装済みであり、[現行設計](../backend/services/family-memory-and-chat-backends.md)を参照する。Passkey認証とユーザー・ロール連携も [ADR-261228 Passkey認証とユーザー・ロール管理の統合方式](ADR-261228-passkey-auth-and-role-management.md) に基づき実装済みである。

## 背景

現行の `chat` モードは [AgentServer](../backend/services/agent-server.md) の Mastra エージェント `sincromisor-character` を用いて「特定分野に詳しいスペシャリスト」として動作し、セッション横断の記憶はすべて無効化されている（[character.ts](../../../sincromisor-server/agent-server/src/mastra/agents/character.ts)）。

これに対し、次の 3 つの用途を単一プロダクトで両立させたい要求がある。

1. **スペシャリスト（`specialist`）**: 既存の特定分野向けキャラクター構成を維持する。
2. **家族（`family`）**: 複数ユーザー×1キャラクターで対話を長期記憶し、関係性や話題を共有しながら成長するキャラクターを実現する。複数ユーザーは「完全な他人」として厳格に隔離せず、家族・仲間として扱う。記憶の更新・削除はエージェントの自律処理を基本としつつ、小型モデルでの誤記憶を管理者が修正できるようにする。
3. **作業エージェント（`worker`）**: `hermes-agent` などの自律エージェントハーネスを音声対話のバックエンドとして任意接続できるようにする。

一方で、Sincromisor には次の実行制約がある。

- 利用者に複雑な前提知識を求めず、`docker compose up` と省 VRAM なローカル LLM（既定 `gemma-4-E2B-it`、`--ctx-size 4096`、`--parallel 1`）で動作する最小構成を崩さないこと。
- リアルタイム音声対話の初回応答時間（TTFT）と、[streamMemory.ts](../../../sincromisor-server/agent-server/src/mastra/streamMemory.ts) が担う発話取消（Barge-in）・投機的 LLM 生成の履歴保護を損なわないこと。
- 将来的に大型ローカルモデル・外部 OpenAI 互換 API・Passkey 認証とユーザー/ロール管理へ拡張できること。

## 決定

- **3種のチャットバックエンドをデプロイ時に切り替える**: `text-processor` のチャットクライアントを抽象化し、環境変数 `SINCRO_CHAT_BACKEND`（`specialist` / `family` / `worker`、既定 `specialist`）で切り替える。既定の最小構成（`full,chat` + `specialist`）の動作と既存契約は変えない。
- **`family` は Mastra（`agent-server`）＋ LibSQL 上の専用記憶層で実装する**: 既存の `sincromisor-character` を維持したまま別エージェント `sincromisor-family` を登録し、同一コンテナ・単一 LibSQL 内に4層記憶（人格の核・家族共有記憶・メンバープロフィールと関係性・エピソード記憶と自己成長メモ）と FTS5 検索を持つ。
- **同期パス（話す）と非同期パス（覚える・成長する）を分離する**: 会話中は読み取り専用の予算内プロンプト注入のみを行い、応答中の記憶書き込みツール呼び出しを行わない。自律的な記憶の追加・更新・統合・削除は、`streamMemory.ts` で確定コミットされた発話だけを対象に、セッション終了または無発話アイドル時の非同期ワーカーで実行する。
- **会話用 LLM と記憶統合用 LLM を独立設定できるようにする**: 未指定時は既定の `llama-server` を共用しつつ、任意設定で記憶統合だけ大型ローカルモデルや外部 OpenAI 互換 API を指定できる構成とする。また、小型モデルでの誤記憶を補うため、管理者認可保護下の記憶メンテナンス HTTP API を設ける。
- **`worker`（`hermes-agent` 等）は任意バックエンドとして分離する**: OpenAI 互換ストリーミング（`/v1/chat/completions`、`stream_tool_progress: false`）で接続し、自律ツール実行の副作用防止のため投機的生成は無効（`supports_speculative = False`）とする。既定の `full,chat` プロファイルには同梱しない。
- **Passkey 認証・ロール連携との識別子境界**: 記憶の紐付けには不変の `user_id`（認証無効時は既定値 `local-default`）と `role`（`admin` / `member` / `guest`）の型を用い、認証・ユーザー管理の実装詳細は [Passkey認証とユーザー・ロール管理の統合設計](../architecture/passkey-auth-and-roles.md) へ分離する。

## 検討した選択肢

| 選択肢                                                   | 利点                                                             | 欠点と判断                                                                                                                                       |
| -------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mastra を `hermes-agent` へ全面置換する                  | 自律記憶・スキル学習・外部記憶プラグインが最初から揃う           | 最低 64,000 トークンの文脈要件と多数ツール前提が既定の `gemma-4-E2B-it`（4096）と乖離する。投機生成・Barge-in 保護や権限分離の再構築負担が大きい |
| Mastra 標準の Working Memory / Observational Memory のみ | 既存パッケージ設定だけで有効化できる                             | 応答中のツール更新は小型モデルで遅延・失敗を招く。Observational Memory の `resource` 共有は非推奨傾向で、家族共有と管理者保守の要件を満たさない  |
| 外部記憶サーバー（Honcho / Mem0 / Graphiti）や Letta     | 関係性推論やグラフ記憶が高機能                                   | 追加コンテナ・DB・LLM 負荷が増え、単一ホスト最小構成とライセンス/運用面の負担が大きい。将来の記憶バックエンド差し替え候補として留める            |
| **Mastra 継続＋自前 LibSQL 家族記憶層＋3バックエンド**   | 最小構成・音声低遅延・発話取消保護を維持し、家族モデルに最適化可 | 自前の記憶統合プロンプトと管理者メンテナンス API の保守が必要だが、制約適合性と段階拡張性の両面で最も妥当                                        |

## 影響

- **互換性**: 既定値 `SINCRO_CHAT_BACKEND=specialist` では既存の `sincromisor-character`、MessagePack 契約、フロントエンド RTC 契約へ破壊的変更を生じさせない。
- **保守範囲**: `agent-server` に家族記憶ストア・非同期統合ワーカー・管理者メンテナンス API、`text-processor` にバックエンド抽象と `worker` クライアントが追加される。
- **小型モデル時の制約**: `gemma-4-E2B-it` などの小型モデルでは自律記憶統合の構造化出力が失敗し得るため、検証失敗時に既存記憶を破壊せず安全にスキップする保護と、管理者メンテナンス API・記憶用 LLM の独立設定で運用上の逃げ道を確保する。
- **認証モードとの両立**: `SINCRO_AUTH_MODE=disabled`（既定）では既定ユーザー `local-default` で動作し、`SINCRO_AUTH_MODE=passkey` では `sincro-rtc` の Passkey セッションから確定した `user_id` / `role` による識別とロール認可が有効になる。

## 見直し条件

- 自前 LibSQL 記憶層と非同期統合だけでは長期的な関係性推論や矛盾解消の品質が不足した場合、記憶リポジトリ境界の裏側を外部記憶エンジン（Honcho 等）へ差し替える構成を再検討する。
- ローカル LLM の標準スペックが大幅に向上し、64,000 トークン級の自律エージェントを単一 GPU の既定構成で低遅延運用できるようになった場合、`worker` の位置付けと既定構成を見直す。
- Passkey 認証・ユーザー管理の統合設計時に、メンバー間の記憶可視性やロール権限の追加要件が生じた場合は、本 ADR と設計文書を同時に更新する。

## 参照

- [家族長期記憶と3種のチャットバックエンド](../backend/services/family-memory-and-chat-backends.md)
- [AgentServer](../backend/services/agent-server.md)
- [TextProcessor](../backend/services/text-processor.md)
- [Docker Compose](../infrastructure/compose.md)
- 起票・関連タスク:
    - [設計・ADRタスク](../../../tasks/documentation/task-261228000414-chat-agent-backends-and-family-memory-design/task.md)
    - [家族長期記憶ストア](../../../tasks/backend/task-261228000424-agent-server-family-memory-store/task.md)
    - [非同期・自律統合ジョブ](../../../tasks/backend/task-261228000432-agent-server-family-memory-consolidation/task.md)
    - [管理者記憶メンテナンスAPI](../../../tasks/backend/task-261228000432-agent-server-family-memory-admin-api/task.md)
    - [チャットバックエンド切替](../../../tasks/backend/task-261228000424-text-processor-chat-backend-switching/task.md)
    - [作業エージェントバックエンド](../../../tasks/backend/task-261228000432-chat-worker-backend-hermes-adapter/task.md)
    - [Passkey認証・ロール統合設計](../../../tasks/documentation/task-261228000424-passkey-user-auth-and-role-design/task.md)
