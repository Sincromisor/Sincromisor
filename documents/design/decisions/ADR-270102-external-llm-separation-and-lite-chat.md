# ADR-270102 LLM推論エンジンの分離と2GB VPS向け軽量チャット構成

## 状態

採用（実装・ローカル検証済み）。既定構成（`SINCRO_LLM_ENGINE=llama`、同梱 `llama-server`、`COMPOSE_PROFILES=full,chat`）の互換性は維持する。[制限付き試験](../../../tasks/performance/task-270102182941-chat-lite-validation/task.md)で両モードの音声往復と会話履歴を確認した。外部推論にはローカルモックを使い、VPS 実機や各社 API の性能は評価していない。

## 背景

変更前の `chat` モードは [AgentServer](../backend/services/agent-server.md)（Mastra + LibSQL）から OpenAI 互換 HTTP で内部の `llama-server` に接続していたが、Docker Compose の起動依存、API 認証キーの有無、および Consul / `bandog` の死活監視が同梱 `llama-server` と密結合していた。

これに対し、実運用では次の課題と要求が生じている。

1. **ローカル推論エンジンの多様化と資源共有**: ハードウェアに応じて vLLM・SGLang・Ollama・LM Studio・単体 llama.cpp・MLX-LM などの推論サーバーを使い分け、他用途と GPU 資源を共有したい。同梱 `llama-server` による GPU 占有や固定イメージの性能制約を避けたい。
2. **GPU なし環境での汎用 OpenAI 互換 API 利用**: GPU を持たない環境やクラウドの無料枠・クレジット（例: クラウド API の OpenAI 互換エンドポイント）を活用して `chat` モードを動かしたい。
3. **メモリ 2GB 級 VPS での `sincro` / `chat` 併用**: 軽量シンクロ構成（[sincro-lite](../infrastructure/compose.md#単一ホストでの軽量シンクロ)）では `chibi-tts` と TinyASR で最大約 785 MiB に収まることが確認できた。LLM 推論を外部 OpenAI 互換 API へ委ねれば、同一の 2GB 級 VPS 上で「キャラクターになる（`sincro`）」と「キャラクターと話す（`chat`）」を併用できる構成を現実的に提供できる。

一方で、Sincromisor の既定原則（利用者に LLM 知識を求めず `docker compose up` でローカル完結起動できること、外部 API の採用を必須前提にしないこと）と、既存の 3 種チャットバックエンド（[ADR-261228](ADR-261228-chat-agent-backends-and-family-memory.md)）との整合を崩さない必要がある。

## 決定

- **エージェント責務と LLM 推論基盤を直交 2 軸へ分離する**: 既存の `SINCRO_CHAT_BACKEND`（`specialist` / `family` / `worker`）は人格・会話履歴・家族長期記憶・MCP ツール・自律作業の責務を表し、新設する `SINCRO_LLM_ENGINE`（`llama` 既定 / `external`）は `agent-server` が利用する推論基盤の配備方式を表す。
- **外部 LLM は `agent-server` の汎用 OpenAI 互換 `/v1/chat/completions` へ集約する**: `agent-server` に会話用 Bearer キー（`SINCRO_AGENT_LLM_API_KEY`）と `api: "chat"` 指定を追加し、ローカル推論サーバー・クラウドの公式 OpenAI 互換 API・ユーザー管理の互換プロキシを単一の HTTP 境界で接続する。特定サービス向けの独自認証や消費者向けサブスクリプションの非公式接続は本体へ組み込まない。
- **Compose モジュール切替と監視境界を既存流儀へ揃える**: `compose/llm/${SINCRO_LLM_ENGINE:-llama}.yml` をルート [compose.yml](../../../compose.yml) の `include.path` へ組み込む。`external` 選択時は `llama-server` と `llama-model-initializer` の起動・GPU 予約・モデル取得を除外し、`consul-chat-registrar` と `bandog` は `AgentServer` のみを登録・監視する（外部 API への定期ヘルスチェックは行わない）。
- **CPU 両モード認識器レイアウト `cpu-all` と 2GB VPS 向け `chat-lite` を追加する**: `SINCRO_RECOGNIZER_LAYOUT=cpu-all` で TinyASR により `chat` と `sincro` の両モードを提供する。単一ホスト 2GB 級 VPS 向けには `compose/chat-lite.yml`（プロファイル `chat-lite`、`cpu-all` + `chibi-tts` + `SINCRO_LLM_ENGINE=external` + `agent-server`、中央ログ・保存・キャッシュ無効）を提供する。

## 検討した選択肢

| 選択肢                                                             | 利点                                                       | 欠点と判断                                                                                                                                                 |
| ------------------------------------------------------------------ | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text-processor` から汎用 OpenAI 互換 API へ直結する新バックエンド | `agent-server`（Node.js）の常駐メモリ約 200〜300 MiB 節約  | 会話履歴・キャラクター指示・Mastra Studio・MCP・家族長期記憶を Python 側で二重実装することになり負債が大きい。`agent-server` 経由で 2GB に収まるため不採用 |
| `compose.yml` に LLM 用プロファイル（例: `chat-external`）を増設   | `include` ファイル追加が不要                               | `full,chat` や分散配置 `backend,chat` のプロファイル組み合わせが肥大化する。既存の `SINCRO_SYNTHESIZER_ENGINE` 等と流儀が揃う `include` 切替を採用         |
| クラウド各社ごとの専用 SDK（Gemini / Anthropic 等）を追加          | ベンダー固有パラメータを直接扱える                         | 依存・保守対象が増え、ローカル推論エンジンと設定体系が分断される。汎用 OpenAI 互換 HTTP へ統一する                                                         |
| **2 軸分離（`SINCRO_LLM_ENGINE`）＋ `cpu-all` ＋ `chat-lite`**     | 既定ローカル完結を維持しつつ全ユースケースを一貫設計で対応 | `agent-server` の常駐分だけ `sincro-lite` よりメモリが増えるため、2GB VPS では `chibi-tts` 推奨と実測による境界確認が必要                                  |

## 影響

- **互換性**: 既定の `SINCRO_LLM_ENGINE=llama` と既存 `SINCRO_RECOGNIZER_LAYOUT`（`current` / `cpu-chat` / `cpu-sincro`）、および `sincro-lite` 構成には破壊的変更を生じさせない。
- **運用・プライバシー境界**: `external` でクラウド API 等を指定する場合、会話本文や家族記憶スナップショットの送信先管理・利用規約・課金管理は利用者の責務とする。投機的生成（`SINCRO_PREEMPTIVE_LLM_ENABLED`）や `family` の非同期記憶統合・MCP ツール往復がリクエスト数を増やす点を利用者向け文書に明記する。
- **推論（Thinking / Reasoning）モデル利用時の遅延**: 同梱 `llama-server` では `--reasoning off` を強制しているが、外部サーバーや商用 API で推論トークンが有効なモデルは初回応答時間（TTFT）が延び得る。音声対話用途では非推論モデルまたはサーバー側での思考抑止を推奨する。
- **2GB VPS の前提条件**: イメージのビルドは 2GB を超えるメモリを要するため、GHCR の公開イメージ取得（`docker compose pull`）を前提とする。音声合成は `chibi-tts` を既定・推奨とし、`irodori` は再読込時メモリ上限が逼迫するため非推奨（または余裕のある環境向け）として案内する。

## 見直し条件

- ローカルの制限付き試験（[chat-lite 検証タスク](../../../tasks/performance/task-270102182941-chat-lite-validation/task.md)）では常駐 9 サービス合計が最大 984 MiB に収まったが、VPS 実機・長時間運転や今後の機能追加によって 2GB 環境でのメモリ余裕が不足した場合は、`agent-server` の軽量化または `text-processor` 側の軽量履歴バックエンドを再検討する。
- 外部 OpenAI 互換 API において、推論トークン抑止や追加 HTTP ヘッダーの指定が実運用上の強い制約となった場合、任意のモデル設定・ヘッダー拡張を後続タスクで追加する。
- 主要なローカル推論エンジンが OpenAI Responses API のみへ移行し `/v1/chat/completions` が非推奨となった場合、`api: "chat"` 固定を見直す。

## 参照

- [LLM推論エンジンの分離と軽量チャット構成](../backend/services/external-llm-and-lite-chat.md)
- [ADR-261228 3種のチャットバックエンド切替と家族キャラクター長期記憶](ADR-261228-chat-agent-backends-and-family-memory.md)
- [AgentServer](../backend/services/agent-server.md)
- [Docker Compose](../infrastructure/compose.md)
- [Consul](../infrastructure/consul.md)
- 関連タスク:
    - [AgentServer 外部 LLM 認証・接続検証](../../../tasks/backend/task-270102182922-agent-server-external-llm-auth/task.md)
    - [CPU 両モード認識器レイアウト cpu-all](../../../tasks/sincro-rtc/task-270102182922-recognizer-layout-cpu-all/task.md)
    - [Compose LLM エンジン分離と監視切替](../../../tasks/infrastructure/task-270102182927-compose-llm-engine-separation/task.md)
    - [2GB VPS 向け軽量チャット構成 chat-lite](../../../tasks/infrastructure/task-270102182936-chat-lite-profile/task.md)
    - [2vCPU・2GB 相当での chat-lite 実測検証](../../../tasks/performance/task-270102182941-chat-lite-validation/task.md)
