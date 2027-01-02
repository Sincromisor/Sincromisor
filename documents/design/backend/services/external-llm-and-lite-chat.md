# バックエンド・インフラ: LLM推論エンジンの分離と軽量チャット構成

## 要約

- 本書は [ADR-270102](../../decisions/ADR-270102-external-llm-separation-and-lite-chat.md) に基づく現在の構成を示す。個別の接続・監視条件は [AgentServer](agent-server.md)・[Docker Compose](../../infrastructure/compose.md)・[Consul](../../infrastructure/consul.md)・[全体構成](../../architecture/overview.md) を参照する。
- `SINCRO_LLM_ENGINE`（`llama` 既定 / `external`）で `agent-server` と同梱 `llama-server` の Compose 依存・認証・監視を分離し、ローカルの多様な推論エンジンや汎用 OpenAI 互換 API へ接続する。
- TinyASR で `chat` と `sincro` の両モードを提供する認識器レイアウト `cpu-all` と、メモリ 2GB 級 VPS で `sincro` と `chat` を併用できる軽量構成 `chat-lite` を提供する。

## 対象範囲

- **対象**:
    - `SINCRO_LLM_ENGINE` による同梱 `llama-server` と外部 OpenAI 互換 API の切替構成
    - `agent-server` の会話用 LLM 認証キー・接続検証・記憶統合 LLM への継承・診断分類
    - `consul-chat-registrar` と `bandog` の監視対象切替
    - `SINCRO_RECOGNIZER_LAYOUT=cpu-all` および 2GB 級 VPS 向け `chat-lite` 構成
- **非対象**:
    - `worker` バックエンド（`hermes-agent` 等）の既存直結仕様（[家族長期記憶と3種のチャットバックエンド](family-memory-and-chat-backends.md) を維持）
    - 特定クラウド事業者の独自 API / 消費者向けサブスクリプション認証の個別実装
    - ブラウザー内推論や Python サービスのプロセス統合

## 2軸の責務分離

チャット機能は「エージェント責務（`SINCRO_CHAT_BACKEND`）」と「LLM 推論基盤（`SINCRO_LLM_ENGINE`）」の 2 軸で構成する。

```mermaid
flowchart LR
    TP["text-processor"] -->|"specialist / family"| AS["agent-server\n(Mastra / Studio / MCP / 家族記憶)"]
    TP -->|"worker"| WK["外部自律エージェント\n(hermes-agent 等)"]
    AS -->|"SINCRO_LLM_ENGINE=llama (既定)"| LL["同梱 llama-server"]
    AS -->|"SINCRO_LLM_ENGINE=external"| EX["外部 OpenAI 互換 API\n(vLLM / SGLang / Ollama / LM Studio /\nクラウド互換エンドポイント等)"]
```

| `SINCRO_CHAT_BACKEND`   | `SINCRO_LLM_ENGINE` | `agent-server` | `llama-server` | 主な用途                                                      |
| ----------------------- | ------------------- | -------------- | -------------- | ------------------------------------------------------------- |
| `specialist` / `family` | `llama`（既定）     | 起動           | 起動（GPU）    | 単一ホスト既定構成（`docker compose up` でローカル完結）      |
| `specialist` / `family` | `external`          | 起動           | 起動しない     | 既存 GPU 推論サーバー共有、外部 OpenAI 互換 API、2GB VPS 利用 |
| `worker`                | 任意（未使用）      | 不要           | 不要           | `hermes-agent` 等の外部自律作業エージェント直結               |

## 設定と Docker Compose 分離

### 環境変数の配置（1 変数 1 ファイル原則）

| 環境変数                   | 既定値                        | 設定例                                                           | 消費先                                                           | 役割                                                                               |
| -------------------------- | ----------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `SINCRO_LLM_ENGINE`        | `llama`                       | [examples/compose.env](../../../../examples/compose.env)         | [compose.yml](../../../../compose.yml)・`agent-server`・`bandog` | LLM 配備方式（`llama` / `external`）。起動サービスが変わるためルート `.env` に置く |
| `SINCRO_AGENT_LLM_URL`     | `http://llama-server:8080/v1` | [examples/env/chat.env](../../../../examples/env/chat.env)       | `agent-server`                                                   | OpenAI 互換 API のベース URL（`external` 時は明示設定を必須とする）                |
| `SINCRO_AGENT_LLM_MODEL`   | `gemma-4-E2B-it`              | [examples/env/chat.env](../../../../examples/env/chat.env)       | `agent-server`・`llama-server`・`llama-model-initializer`        | 接続先 API へ渡すモデル識別子                                                      |
| `SINCRO_AGENT_LLM_API_KEY` | 空欄（任意）                  | [examples/env/secrets.env](../../../../examples/env/secrets.env) | `agent-server`                                                   | 会話用 OpenAI 互換 API の Bearer 認証キー（ログ・例外へ出力しない）                |

### Compose モジュール構成

ルート [compose.yml](../../../../compose.yml) の `include.path` で `compose/llm/${SINCRO_LLM_ENGINE:-llama}.yml` を読み込み、既存の `compose/synthesizers/` や `compose/recognizer-layouts/` と同じ `!override` / `!reset` 方式で切り替える。

- [compose/agent-server.yml](../../../../compose/agent-server.yml):
    - `agent-server` は `llama-server` へ依存せず、環境変数として `SINCRO_LLM_ENGINE` と `SINCRO_AGENT_LLM_API_KEY` を受け取る。
    - `consul-chat-registrar` の基本コマンドは `/consul/config/agent-server.json` のみとする。
- [compose/llm/llama.yml](../../../../compose/llm/llama.yml)（既定）:
    - `agent-server` へ `depends_on: { llama-server: { condition: service_healthy } }` を付与する。
    - `consul-chat-registrar` のコマンドを `/consul/config/agent-server.json` と `/consul/config/llama-server.json` の 2 件に設定する。
- [compose/llm/external.yml](../../../../compose/llm/external.yml):
    - `llama-server` と `llama-model-initializer` の `profiles` を `!override [llm-disabled]` とし、`chat` プロファイルでの起動・GPU 予約・GGUF ダウンロードを完全に除外する。
    - 同一ホスト上で動作する推論サーバーへ Linux コンテナから到達できるよう、`agent-server` に `extra_hosts: ["host.docker.internal:host-gateway"]` を設定する。

## AgentServer の OpenAI 互換接続契約

接続と失敗処理の実装は [config.ts](../../../../sincromisor-server/agent-server/src/mastra/config.ts)・[application.ts](../../../../sincromisor-server/agent-server/src/mastra/application.ts)・[conversationModel.ts](../../../../sincromisor-server/agent-server/src/mastra/conversationModel.ts)・[failureDiagnostics.ts](../../../../sincromisor-server/agent-server/src/mastra/failureDiagnostics.ts)・[runtimeDiagnostics.ts](../../../../sincromisor-server/agent-server/src/mastra/runtimeDiagnostics.ts) を参照する。

- **モデル定義**: `ConversationModel`（`ModelRouterLanguageModel` を継承した秘密保護ラッパー）へ `OpenAICompatibleConfig`（`providerId`・`modelId`・`url`・`api: "chat"`、および `SINCRO_AGENT_LLM_API_KEY` 指定時のみ `apiKey`）を渡す。`/v1/responses` 未対応のローカル互換サーバーや外部 API でも確実に `/v1/chat/completions` を使用する。
- **起動時検証**:
    - `SINCRO_LLM_ENGINE` は `llama` / `external` のみを受理し、未知の値を拒否する。
    - `SINCRO_LLM_ENGINE=external` のとき、`SINCRO_AGENT_LLM_URL` が既定内部先（`http://llama-server:8080/v1`、ホスト `llama-server`）のままの場合は設定漏れとして起動を拒否する。URL に認証情報（`user:pass@`）やフラグメントを含む場合も拒否する。
    - `SINCRO_AGENT_LLM_API_KEY` に改行や空白のみの値が含まれる場合は拒否し、エラーメッセージにはキー名のみを示す。
- **家族長期記憶統合へのキー継承**: `resolveMemoryLlmConfig` は記憶統合専用 URL 未指定（会話用 LLM 共用）時、専用キー（`SINCRO_AGENT_MEMORY_LLM_API_KEY`）が空であれば `SINCRO_AGENT_LLM_API_KEY` を引き継ぐ。専用 URL を明示した場合は、同じ接続先でも会話用キーを引き継がない。
- **失敗分類と秘密保護**: HTTP 401 / 403（`permission_denied`）、429（`rate_limited`）、503（`http_503`）およびタイムアウト・接続失敗を固定語彙の診断コードへ分類し、`ConversationModel` で開始前例外・受信途中エラー・Studio 一括生成の失敗から API キー・接続先 URL・外部エラー自由文を除去する。`llm_request` ログの `peer` は既存検索との互換を保つため接続先によらず `llama_server` とする。

## Consul と bandog の監視境界

- [Docker/consul/bandog.sh](../../../../Docker/consul/bandog.sh) は `SINCRO_CHAT_BACKEND`・`SINCRO_RECOGNIZER_LAYOUT` に加えて `SINCRO_LLM_ENGINE`（既定 `llama`）を参照する。
    - `SINCRO_LLM_ENGINE=llama`（かつ `specialist` / `family` かつ `chat` 提供レイアウト）: `AgentServer` と `LlamaServer` を必須監視する（現行どおり）。
    - `SINCRO_LLM_ENGINE=external`（かつ同上）: `AgentServer` のみを必須監視する。外部 OpenAI 互換 API への定期ヘルスチェックは課金・レート制限・エンドポイント仕様差の原因になるため Consul 登録しない。
    - 未知の `SINCRO_LLM_ENGINE` 値は異常状態を残して監視を終了する。

## CPU両モードレイアウト（`cpu-all`）と 2GB VPS 向け `chat-lite`

### `SINCRO_RECOGNIZER_LAYOUT=cpu-all`

GPU を持たない単一ホストで「キャラクターになる（`sincro`）」と「キャラクターと話す（`chat`）」を併用するための認識器レイアウトが `cpu-all` である。

| 配置         | 起動する認識器 | `chat`  | `sincro` | `bandog` のチャット監視 |
| ------------ | -------------- | ------- | -------- | ----------------------- |
| `current`    | NeMo（GPU）    | NeMo    | NeMo     | 対象（`worker` 除く）   |
| `cpu-chat`   | TinyASR（CPU） | TinyASR | 非提供   | 対象（`worker` 除く）   |
| `cpu-sincro` | TinyASR（CPU） | 非提供  | TinyASR  | 対象外                  |
| `cpu-all`    | TinyASR（CPU） | TinyASR | TinyASR  | 対象（`worker` 除く）   |

- Go 側（[recognizer_layout.go](../../../../sincromisor-server/sincro-rtc/internal/config/recognizer_layout.go)）は `cpu-all` で `chat`・`sincro` ともに `SpeechRecognizerCPU` を返し、`/api/v1/RTCSignalingServer/config.json` に両モードを公開する。
- `compose/recognizer-layouts/cpu-all.yml` は `speech-recognizer` を `recognizer-disabled`、`speech-recognizer-cpu` を `[full, backend]` とする。

### 2GB VPS 向け軽量構成（`chat-lite`）

[sincro-lite](../../infrastructure/compose.md#単一ホストでの軽量シンクロ) の構成に AgentServer を加えたものが [compose/chat-lite.yml](../../../../compose/chat-lite.yml)（プロファイル `chat-lite`）と [examples/chat-lite.env](../../../../examples/chat-lite.env) である。

- **起動サービス**: `sincro-lite` の常駐 8 サービス（Consul サーバー・エージェント、フロント、RTC、音声抽出、CPU 認識、テキスト処理、音声合成）＋ `agent-server` の **常駐 9 サービス＋初期化 1 件（`service-initializer`）**。中央ログ基盤・`bandog`・`consul-chat-registrar`・`llama-server`・Redis・SeaweedFS・独立日本語解析は起動しない。
    - `compose/chat-lite.yml` では `agent-server` の `depends_on` から `consul-chat-registrar` を `!reset null` で除外し、ログドライバーを全対象サービスで `local` へ上書きする。
    - `agent-server` へ `NODE_OPTIONS=--max-old-space-size=256`（`SINCRO_AGENT_NODE_OPTIONS` で変更可）を与え、V8 の旧世代ヒープの増加を抑える。
- **初期設定の目安（`examples/chat-lite.env`）**:
    - `COMPOSE_PROFILES=chat-lite`、`COMPOSE_FILE=compose.yml:compose/chat-lite.yml`
    - `SINCRO_RECOGNIZER_LAYOUT=cpu-all`、`SINCRO_CPU_RECOGNIZER_THREADS=1`、`SINCRO_CPU_RECOGNIZER_BEAM_SIZE=1`
    - `SINCRO_SYNTHESIZER_ENGINE=chibi`（2GB VPS の推奨）、`SINCRO_PROCESSOR_SEGMENTATION=punctuation`、`SINCRO_RTC_MAX_SESSIONS=1`、`SINCRO_TRANSLATE_MODE=off`
    - `SINCRO_LLM_ENGINE=external`、`SINCRO_RECOGNIZER_STORAGE=off`、`SINCRO_SYNTHESIZER_CACHE_POLICY=off`、`SINCRO_LOG_CONVERSATION_ENABLED=false`、`SINCRO_LOG_SYNTHESIS_ENABLED=false`
- **実装・確認済みの範囲**は、論理 CPU 2 基を共有し、コンテナのメモリ上限合計を 1,872 MiB に制限した環境での 1 接続である。ローカルモックを使い、会話とシンクロでそれぞれ 3 発話の往復を確認した。[実測条件と結果](../../../../tasks/performance/task-270102182941-chat-lite-validation/task.md)と[利用手順](../../../../README.md#gpu-を使わずに会話とシンクロを使う)を参照する。

## 変更時チェックリスト

- **同時確認ファイル**: `compose.yml`、`compose/llm/{llama,external}.yml`、`compose/agent-server.yml`、`compose/chat-lite.yml`、`compose/recognizer-layouts/cpu-all.yml`、`Docker/consul/bandog.sh`、`examples/compose.env`、`examples/chat-lite.env`、`examples/env/{chat,secrets}.env`、`sincromisor-server/agent-server/src/mastra/{config,application,conversationModel,failureDiagnostics,runtimeDiagnostics}.ts`、`sincromisor-server/sincro-rtc/internal/config/{recognizer_layout,flags}.go`、`scripts/docker-images-audit.mjs`
- **主な確認コマンド**:
    - `agent-server`: `npm test` / `npm run check`（`sincromisor-server/agent-server`）
    - `sincro-rtc`: `go test ./internal/config/... ./internal/signaling/... ./internal/pipeline/client/...`（`sincromisor-server/sincro-rtc`）
    - インフラ・Compose: `npm run test:infra`、`npm run test:infra:compose`
- **変更時に同期する設計文書**: [AgentServer](agent-server.md)、[Docker Compose](../../infrastructure/compose.md)、[Consul](../../infrastructure/consul.md)、[全体構成](../../architecture/overview.md)、[ログ設計](../../infrastructure/logging.md)、[README.md](../../../../README.md)

## 参照

- [ADR-270102 LLM推論エンジンの分離と2GB VPS向け軽量チャット構成](../../decisions/ADR-270102-external-llm-separation-and-lite-chat.md)
- [AgentServer](agent-server.md)
- [家族長期記憶と3種のチャットバックエンド](family-memory-and-chat-backends.md)
- [Docker Compose](../../infrastructure/compose.md)
- [Consul](../../infrastructure/consul.md)
- [軽量シンクロの音声往復とメモリ使用量検証](../../../../tasks/performance/task-270102025522-sincro-lite-validation/task.md)
