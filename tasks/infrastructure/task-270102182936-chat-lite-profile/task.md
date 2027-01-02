# 2GB VPS向けにsincroとchatを併用する軽量構成chat-liteを提供する

## 背景 / 目的

[ADR-270102](../../../documents/design/decisions/ADR-270102-external-llm-separation-and-lite-chat.md) およびユーザー要求に基づき、GPU を持たないメモリ 2GB 級の単一ホスト（VPS 等）で、外部 OpenAI 互換 API を利用しながら「キャラクターになる（`sincro`）」と「キャラクターと話す（`chat`）」の両方を 1 人で利用できる軽量構成を用意する。

既存の [compose/sincro-lite.yml](../../../compose/sincro-lite.yml)（`sincro` 専用・常駐 8 サービス）に `agent-server` を加えつつ、不要な中央ログ基盤・`bandog`・`consul-chat-registrar`・`llama-server`・保存先を省くことで 2GB RAM の枠内へ収める。

## 完了条件（受け入れ条件）

- [x] `compose/chat-lite.yml`（プロファイル `chat-lite`）と `examples/chat-lite.env` を追加し、初期化 1 件（`service-initializer`）と常駐 9 サービス（`sincro-consul-server`・`consul-agent`・`sincro-frontend`・`sincro-rtc`・`speech-extractor`・`speech-recognizer-cpu`・`text-processor`・`voice-synthesizer`・`agent-server`）だけで構成解決・起動できる。
- [x] `examples/chat-lite.env` が `SINCRO_RECOGNIZER_LAYOUT=cpu-all`、`SINCRO_SYNTHESIZER_ENGINE=chibi`、`SINCRO_LLM_ENGINE=external`、認識 1 スレッド・ビーム幅 1、句読点分割、同時 1 接続、録音保存・合成キャッシュ・翻訳・会話本文ログ無効を初期値とし、利用者が `env/chat.env` と `env/secrets.env` に外部 OpenAI 互換 API の URL・モデル名・（任意）API キーを設定すれば `sincro` と `chat` の両方を使える。
- [x] `compose/chat-lite.yml` が対象全サービスのログドライバーを `local` へ上書きし、`agent-server` の `depends_on` から `consul-chat-registrar` を除外するとともに、2GB 環境でのメモリ安全策として `NODE_OPTIONS`（既定 `--max-old-space-size=256`、環境変数で上書き可）を与える。
- [x] 既存の `compose/sincro-lite.yml`・`examples/sincro-lite.env` および標準構成（`full,chat`）の既定動作・サービス一覧を変更しない。
- [x] Compose テストで `examples/chat-lite.env` のサービス構成・依存・ログ設定・環境変数反映を確認し、[compose.md](../../../documents/design/infrastructure/compose.md)・[logging.md](../../../documents/design/infrastructure/logging.md)・[README.md](../../../README.md) に利用手順と制約（公開イメージ取得前提、`chibi-tts` 推奨、Mastra Studio の `127.0.0.1:4111` 限定維持）を反映する。

## 設計判断

- `sincro-lite`（シンクロ専用・`agent-server` なし）はそのまま残し、チャット併用構成を `chat-lite` として明確に分けることで既存利用者の構成を壊さない。
- `text-processor` は Docker 内部 DNS で `http://agent-server:4111` へ直結するため、`chat-lite` では `consul-chat-registrar` と `bandog` を省いて常駐メモリを抑える。
- `SINCRO_AGENT_LLM_URL` / `SINCRO_AGENT_LLM_MODEL` / `SINCRO_AGENT_LLM_API_KEY` は既存の分割ファイル（`env/chat.env`・`env/secrets.env`）で設定する案内とし、`examples/chat-lite.env` には起動構成と軽量化設定だけを置く（1 変数 1 ファイルの原則と整合）。

## スコープ境界

- **本タスクで扱う範囲**:
    - `compose/chat-lite.yml`、`examples/chat-lite.env`
    - Compose 構成テスト（[recognizer-layout-compose.test.mjs](../../../scripts/tests/compose/recognizer-layout-compose.test.mjs) または新規 `scripts/tests/compose/chat-lite-compose.test.mjs`）と実起動スモーク（ローカルモック OpenAI 互換 API への接続・`/health/ready`・`/config.json` 確認）
    - `compose.md`、`logging.md`、`README.md` の同期
- **今回は行わないこと**:
    - 2vCPU・2GB メモリ制限下での詳細な往復時間・ピークメモリ実測（後続タスク [task-270102182941-chat-lite-validation](../../performance/task-270102182941-chat-lite-validation/task.md) で実施）
    - `sincro-lite` の仕様変更や Python プロセス統合

## 実装方針

- `compose/chat-lite.yml`:
    - [compose/sincro-lite.yml](../../../compose/sincro-lite.yml) を参考に、`profiles: [chat-lite]` と `logging: !override { driver: local }` を 10 サービス（初期化 1＋常駐 9）へ適用する。
    - `agent-server` に `depends_on: { consul-chat-registrar: !reset null }` と `environment: { NODE_OPTIONS: ${SINCRO_AGENT_NODE_OPTIONS:---max-old-space-size=256} }` を追加する。
- `examples/chat-lite.env`:
    - [examples/sincro-lite.env](../../../examples/sincro-lite.env) をベースに `COMPOSE_PROFILES=chat-lite`、`COMPOSE_FILE=compose.yml:compose/chat-lite.yml`、`SINCRO_RECOGNIZER_LAYOUT=cpu-all`、`SINCRO_LLM_ENGINE=external` を指定し、外部 LLM の設定先（`env/chat.env` と `env/secrets.env`）をコメントで案内する。
- `scripts/tests/compose/`:
    - `examples/chat-lite.env` で `docker compose config --format json` を解決し、サービス一覧（初期化 1＋常駐 9、`llama-server` / `bandog` / `consul-chat-registrar` / `vector` 不在）、全サービス `logging.driver === "local"`、`agent-server` の依存と `extra_hosts`、`sincro-rtc` の `--recognizer-layout cpu-all` を検証する。

## テスト

リポジトリルートで以下を実行する。

```sh
npm run test:infra:compose
COMPOSE_PROFILES=chat-lite docker compose --env-file examples/chat-lite.env -f compose.yml -f compose/chat-lite.yml config --services
node_modules/.bin/prettier --check documents/design/infrastructure/compose.md documents/design/infrastructure/logging.md README.md
```

あわせてローカルの簡易 OpenAI 互換モックサーバーへ接続した状態で `chat-lite` を起動し、`sincro-rtc` の `/health/ready`・`/config.json`（`chat` と `sincro` の両提供）および `agent-server` の死活確認成功を確認する（起動・後片付けは [Docker Compose管理ルール](../../../documents/rules/docker-compose.md) に従う）。

## ドキュメント同期の要否

要。新しい配布構成と設定例を追加するため、[compose.md](../../../documents/design/infrastructure/compose.md)・[logging.md](../../../documents/design/infrastructure/logging.md)・[README.md](../../../README.md) へ `chat-lite` の案内と制約を追記する。

## 確認結果

- 配布例による構成解決、Compose テスト全 29 件、構造と文書整形の検査を通過した。標準構成と軽量シンクロの起動対象は維持し、軽量チャットでは 10 件すべてがローカルログを使う。
- 隔離したプロジェクトで検証用ビルドとローカルの OpenAI 互換モックを使用した。初期化の正常終了と常駐 9 件の健全性、RTC の `/health/ready` の HTTP 200、既存の `/api/v1/RTCSignalingServer/config.json` の `["chat", "sincro"]` を確認した。AgentServer は認証付きでモックから日本語の応答を受信した。実測タスクへ同じ制限付き構成を引き継ぐ。
