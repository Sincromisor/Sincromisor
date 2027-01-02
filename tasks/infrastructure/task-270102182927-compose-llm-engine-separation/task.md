# LLM推論エンジンをSINCRO_LLM_ENGINEで同梱llamaと外部APIに分離する

## 背景 / 目的

[ADR-270102](../../../documents/design/decisions/ADR-270102-external-llm-separation-and-lite-chat.md) と [LLM推論エンジンの分離と軽量チャット構成](../../../documents/design/backend/services/external-llm-and-lite-chat.md) に従い、同梱 `llama-server` への Compose 依存・モデル自動取得・GPU 予約・Consul/bandog 監視を `SINCRO_LLM_ENGINE` で切り離せるようにする。

これにより、ユーザーがホスト上または LAN 内で運用する推論エンジン（vLLM・SGLang・Ollama・LM Studio・単体 llama.cpp 等）や汎用 OpenAI 互換 API へ、既存の `specialist` / `family`（Mastra・Studio・MCP・家族長期記憶）のまま接続できるようにする。

## 完了条件（受け入れ条件）

- [x] [compose.yml](../../../compose.yml) が `compose/llm/${SINCRO_LLM_ENGINE:-llama}.yml` を `include.path` へ組み込み、既定値 `llama` では従来と同一のサービス構成・起動依存・Consul 登録を維持する。
- [x] `SINCRO_LLM_ENGINE=external` では `llama-server` と `llama-model-initializer` が `full,chat` / `backend,chat` / `chat` の起動対象から外れ（GPU 予約・GGUF ダウンロードなし）、`agent-server` が `llama-server` へ依存せず起動し、`extra_hosts` に `host.docker.internal:host-gateway` を持つ。
- [x] [compose/agent-server.yml](../../../compose/agent-server.yml) が `SINCRO_LLM_ENGINE` と `SINCRO_AGENT_LLM_API_KEY` を `agent-server` へ渡し、`consul-chat-registrar` は `llama` 時のみ `/consul/config/llama-server.json` を登録する。
- [x] [bandog.sh](../../../Docker/consul/bandog.sh) と [compose/consul-server.yml](../../../compose/consul-server.yml) が `SINCRO_LLM_ENGINE` を受け取り、`external` 時は `AgentServer` のみを必須監視（`LlamaServer` を除外）、未知の値は異常終了する。
- [x] 1 変数 1 ファイル規約（[env-split-compose.test.mjs](../../../scripts/tests/compose/env-split-compose.test.mjs)）を守り、[examples/compose.env](../../../examples/compose.env) に `SINCRO_LLM_ENGINE`、[examples/env/secrets.env](../../../examples/env/secrets.env) に `SINCRO_AGENT_LLM_API_KEY`、[examples/env/chat.env](../../../examples/env/chat.env) に外部接続の説明を反映する。
- [x] Compose テスト・`docker-images-audit` 単体テストで `llama` / `external` の双方を検証し、[compose.md](../../../documents/design/infrastructure/compose.md)・[consul.md](../../../documents/design/infrastructure/consul.md)・[overview.md](../../../documents/design/architecture/overview.md) を同期する。

## 設計判断

- 起動対象サービスを切り替える変数（`SINCRO_LLM_ENGINE`）は、`SINCRO_SYNTHESIZER_ENGINE` や `SINCRO_RECOGNIZER_LAYOUT` と同じくルート `.env`（正本テンプレート: [examples/compose.env](../../../examples/compose.env)）に配置する。
- `external` 時に外部 OpenAI 互換 API への定期ヘルスチェックは Consul 登録しない（レート制限・課金・エンドポイント仕様差の回避）。
- `examples/env/chat.env` には、外部 API 利用時の注意点（投機的生成 `SINCRO_PREEMPTIVE_LLM_ENABLED` や `family` 記憶統合によるリクエスト増加、推論モデルの応答遅延）を簡潔に併記する。

## スコープ境界

- **本タスクで扱う範囲**:
    - `compose.yml`、`compose/llm/llama.yml`、`compose/llm/external.yml`、`compose/agent-server.yml`、`compose/consul-server.yml`
    - `Docker/consul/bandog.sh`、`scripts/docker-images-audit.mjs`（必要時）
    - `examples/compose.env`、`examples/env/chat.env`、`examples/env/secrets.env`
    - `scripts/tests/compose/`（`llama-compose.test.mjs`・`env-split-compose.test.mjs` 等）と `scripts/tests/integration/bandog-consul.test.mjs` の更新
    - `compose.md`、`consul.md`、`overview.md` の同期
- **今回は行わないこと**:
    - `agent-server` の TypeScript 実装変更（先行タスク [task-270102182922-agent-server-external-llm-auth](../../backend/task-270102182922-agent-server-external-llm-auth/task.md) で完了）
    - 2GB VPS 向けの `chat-lite` プロファイルと設定例（後続タスク [task-270102182936-chat-lite-profile](../task-270102182936-chat-lite-profile/task.md)）
    - 外部推論エンジンごとの個別手順ガイド（必要時に別途整備）

## 実装方針

- `compose/agent-server.yml`:
    - `agent-server.depends_on` から `llama-server` を除去し、`environment` へ `SINCRO_LLM_ENGINE: ${SINCRO_LLM_ENGINE:-llama}` と `SINCRO_AGENT_LLM_API_KEY: ${SINCRO_AGENT_LLM_API_KEY:-}` を追加する。
    - `consul-chat-registrar.command` を `[/consul/config/agent-server.json]` とし、`/consul/config/llama-server.json` マウントは `compose/llm/llama.yml` 側へ移す（または登録コマンドのみ上書き）。
- `compose/llm/llama.yml`:
    - `agent-server.depends_on` へ `llama-server: { condition: service_healthy }` を追加し、`consul-chat-registrar.command` へ `!override` で両設定ファイルを渡す。
- `compose/llm/external.yml`:
    - `llama-server` と `llama-model-initializer` へ `profiles: !override [llm-disabled]` を設定する。
    - `agent-server` へ `extra_hosts: ["host.docker.internal:host-gateway"]` を設定する。
- `compose/consul-server.yml` / `Docker/consul/bandog.sh`:
    - `bandog` の環境変数へ `SINCRO_LLM_ENGINE=${SINCRO_LLM_ENGINE:-llama}` を追加し、`external` のときは `chat_services="AgentServer"` にする。
- `scripts/tests/compose/llama-compose.test.mjs`:
    - `SINCRO_LLM_ENGINE=llama`（既定）の既存検証を維持したまま、`SINCRO_LLM_ENGINE=external` で `llama-server` / `llama-model-initializer` 不在、`agent-server` の `depends_on` / `extra_hosts` / `SINCRO_AGENT_LLM_API_KEY`、`consul-chat-registrar` の単一登録、`bandog` 環境変数を検証するテストを追加する。

## テスト

リポジトリルートで以下を実行する。

```sh
npm run test:infra
npm run test:infra:compose
node_modules/.bin/prettier --check documents/design/infrastructure/compose.md documents/design/infrastructure/consul.md documents/design/architecture/overview.md
```

## ドキュメント同期の要否

要。新規環境変数 `SINCRO_LLM_ENGINE`・`SINCRO_AGENT_LLM_API_KEY`、Compose 切替仕様、監視対象の変更、外部 OpenAI 互換 API 選択時の位置付けを [compose.md](../../../documents/design/infrastructure/compose.md)・[consul.md](../../../documents/design/infrastructure/consul.md)・[overview.md](../../../documents/design/architecture/overview.md) へ反映する。

## 確認結果

- インフラ単体 35 件と Compose 27 件が通過した。既定のモデル初期化・起動待ち・2 件の登録を維持し、外部時は `full,chat`、`backend,chat`、`chat` で同梱モデルの取得・推論・登録が外れる。会話キーは AgentServer だけに渡る。
- 監視対象の分岐と未知値の拒否、イメージ棚卸し、設定例の重複検査、構造検査と文書整形を確認した。外部 API への実接続は後続の軽量構成でローカルモックを使用する。
