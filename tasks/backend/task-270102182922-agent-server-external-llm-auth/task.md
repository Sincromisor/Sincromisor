# AgentServerに外部OpenAI互換LLMの認証キーと接続検証を追加する

## 背景 / 目的

[ADR-270102](../../../documents/design/decisions/ADR-270102-external-llm-separation-and-lite-chat.md) および [LLM推論エンジンの分離と軽量チャット構成](../../../documents/design/backend/services/external-llm-and-lite-chat.md) に基づき、`agent-server` から同梱 `llama-server` 以外のローカル推論サーバーや汎用 OpenAI 互換 API へ安全に接続できるようにする。

現行の [config.ts](../../../sincromisor-server/agent-server/src/mastra/config.ts) と [application.ts](../../../sincromisor-server/agent-server/src/mastra/application.ts) は会話用 LLM の Bearer 認証キー（`apiKey`）や `SINCRO_LLM_ENGINE=external` 時の設定漏れ検証に対応しておらず、家族記憶統合ワーカーも会話用 API キーを引き継がない。

## 完了条件（受け入れ条件）

- [x] `config.ts` が `SINCRO_LLM_ENGINE`（`llama` 既定 / `external`）と任意の `SINCRO_AGENT_LLM_API_KEY` を検証し、未知エンジン・改行や空白のみのキー・認証情報やフラグメントを含む `SINCRO_AGENT_LLM_URL`・`external` 時にホスト `llama-server` のまま残る URL を、秘密値を含めずキー名のみで起動拒否する。
- [x] `application.ts` が `OpenAICompatibleConfig` に `api: "chat"` を明示し、`SINCRO_AGENT_LLM_API_KEY` 指定時のみ `apiKey` を渡す。既定の `SINCRO_LLM_ENGINE=llama`（キー未指定）の動作と既存テストを維持する。
- [x] `resolveMemoryLlmConfig` が、記憶統合専用 URL 未指定（会話用 LLM 共用）かつ専用キー未指定の場合に `SINCRO_AGENT_LLM_API_KEY` を引き継ぎ、専用 URL を別指定した場合は会話用キーを引き継がない。
- [x] [failureDiagnostics.ts](../../../sincromisor-server/agent-server/src/mastra/failureDiagnostics.ts) が HTTP `401` / `403`（`permission_denied`）、`429`（`rate_limited`）、`503`（`http_503`）などの外部 API 失敗を固定語彙で分類し、API キー・接続先 URL・外部エラー自由文をログおよび例外へ露出しない。
- [x] 単体テストとローカルモック OpenAI 互換サーバーを用いた結合確認で、Bearer 認証ヘッダー付与・未設定時省略・記憶統合キー継承・失敗分類を検証し、[AgentServer設計](../../../documents/design/backend/services/agent-server.md) を同期する。

## 設計判断

- 外部接続プロトコルは `/v1/chat/completions`（`OpenAICompatibleConfig.api = "chat"`）に固定し、`/v1/responses` 未対応の互換サーバーでも確実に動作させる。
- 認証キーは Bearer トークン（`SINCRO_AGENT_LLM_API_KEY`）のみを扱い、特定プロバイダー固有の OAuth や独自 SDK は導入しない。
- [runtimeDiagnostics.ts](../../../sincromisor-server/agent-server/src/mastra/runtimeDiagnostics.ts) の `llm_request` ログに記録する `peer` は、既存ログ検索との整合を確認したうえで `llama_server` 固定のままにするか `llm` 等へ更新するかを実装時に整理し、[agent-server.md](../../../documents/design/backend/services/agent-server.md)（変更時は [logging.md](../../../documents/design/infrastructure/logging.md) も）へ明記する。

## スコープ境界

- **本タスクで扱う範囲**:
    - `sincromisor-server/agent-server/` の設定検証・モデル構築・家族記憶統合キー継承・診断分類・テスト
    - [agent-server.md](../../../documents/design/backend/services/agent-server.md)（および必要に応じ [logging.md](../../../documents/design/infrastructure/logging.md)）の同期
- **今回は行わないこと**:
    - Docker Compose ファイル（`compose/llm/*.yml`・`compose/agent-server.yml`）・`bandog.sh`・`examples/*.env` の変更（後続の [Compose LLMエンジン分離タスク](../../infrastructure/task-270102182927-compose-llm-engine-separation/task.md) で実施）
    - 推論トークン抑止用の追加モデルオプションや任意カスタムヘッダー対応

## 実装方針

- `sincromisor-server/agent-server/src/mastra/config.ts`:
    - `SINCRO_LLM_ENGINE`（既定 `"llama"`、`z.enum(["llama", "external"])`）と `SINCRO_AGENT_LLM_API_KEY`（既存の `optionalApiKeySchema` を再利用）を追加する。
    - `SINCRO_AGENT_LLM_URL` に認証情報・フラグメント禁止チェックを揃え、`SINCRO_LLM_ENGINE === "external"` かつ `new URL(url).hostname === "llama-server"` を拒否する。
    - `resolveMemoryLlmConfig` で `usesConversationLlm`（または専用 URL 未指定）の場合のみ `SINCRO_AGENT_LLM_API_KEY` をフォールバックする。
- `sincromisor-server/agent-server/src/mastra/application.ts`:
    - `llmModel` の `providerId` を汎用表記（例: `config.SINCRO_LLM_ENGINE === "external" ? "openai-compatible" : "llama-server"` または `"openai-compatible"`）とし、`api: "chat"` と任意 `apiKey` を渡す。
- `sincromisor-server/agent-server/src/mastra/failureDiagnostics.ts`:
    - `http_status` に応じた `reason` 分類へ `401` / `403` / `429` を追加し、既存の秘密非露出ポリシーを維持する。
- `sincromisor-server/agent-server/src/mastra/__tests__/`:
    - `config.test.ts`、`failureDiagnostics.test.ts`、`familyMemoryConsolidation.test.ts` および実 HTTP モックへの送信確認テストを追加・更新する。

## テスト

`sincromisor-server/agent-server` で以下を実行する。

```sh
npm run check
npm test
```

リポジトリルートで構造・Markdown 検査を実行する。

```sh
npm run check:structure
node_modules/.bin/prettier --check documents/design/backend/services/agent-server.md
```

## ドキュメント同期の要否

要。`SINCRO_LLM_ENGINE` と `SINCRO_AGENT_LLM_API_KEY` の受理・検証条件、記憶統合 LLM へのキー継承、失敗分類の追加を [agent-server.md](../../../documents/design/backend/services/agent-server.md)（`peer` 名を変える場合は [logging.md](../../../documents/design/infrastructure/logging.md) も）へ反映する。

## 確認結果

- AgentServer の型検査と全 50 テストが通過した。実 HTTP モックで会話キーの付与と省略、記憶統合の専用キー優先と専用 URL 指定時の継承抑止を確認した。
- 401・403・429・503 では診断を分類し、外部のエラー本文・キー・接続先をストリーム応答と診断へ出さない。既存検索のため `peer=llama_server` を維持した。
- 構造検査、設計文書の整形検査、全体ゲートと独立評価を通過した。
