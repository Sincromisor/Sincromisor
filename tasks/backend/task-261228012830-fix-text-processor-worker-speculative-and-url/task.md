# text-processorの投機未対応バックエンド応答とworker URL正規化・Dockerfile既定値を修正する

## 背景 / 目的

2026-12-28 に追加した `text-processor` の 3 種チャットバックエンド切替・`worker`（`hermes-agent`）対応と、12/27 導入の投機的LLM生成との相互作用監査で、以下の不具合・不整合が見つかった。

1. `SINCRO_CHAT_BACKEND=worker`（`supports_speculative=False`）と `SINCRO_PREEMPTIVE_LLM_ENABLED=true` を併用すると、`TextProcessorWorker` が投機要求（`confirmed=False`）を `PipelineSpeculativeFailed` を返さず無応答で破棄する。Go 側 `sincro-rtc` は投機実行中と誤認して確定時に採用・確定要求スキップを行うため、当該ターンの応答が永久ハングし `confirmedActive` リースもリークする。
2. `worker_client.py` がベース URL へ `/v1/chat/completions` を固定結合しており、`SINCRO_AGENT_LLM_URL` や `consolidationLlmClient.ts` と異なり末尾 `/v1` 付き URL を指定すると `/v1/v1/chat/completions`（404）になる。
3. `Docker/text-processor/Dockerfile` の既定 `ENV` 宣言が新環境変数（`SINCRO_CHAT_BACKEND`・`SINCRO_PROCESSOR_FAMILY_AGENT_ID`・`SINCRO_PROCESSOR_WORKER_*`）へ未追随。

## 完了条件（受け入れ条件）

- [x] `TextProcessorWorker` で `not request.confirmed and not self.supports_speculative` の要求を受理した場合、無応答破棄せず `PipelineSpeculativeFailed`（`reason="failed"`, 対応する `speech_id` / `attempt_id`）を返送し、後続の確定要求（`confirmed=True`）が通常通り応答できることを単体テストで検証する。
- [x] `worker_client.py` の URL 構築で末尾 `/v1` や `/v1/chat/completions` の有無を正規化し、`http://hermes-agent:8642`・`http://hermes-agent:8642/v1`・`http://hermes-agent:8642/v1/chat/completions` のいずれも正しく `/v1/chat/completions` へ解決することを単体テストで検証する。
- [x] `Docker/text-processor/Dockerfile` に `SINCRO_CHAT_BACKEND`・`SINCRO_PROCESSOR_FAMILY_AGENT_ID`・`SINCRO_PROCESSOR_WORKER_*` の既定 `ENV` 宣言を揃える。
- [x] `documents/design/backend/services/text-processor.md` と `examples/compose.env` を同期し、`worker` バックエンドで `confirmed=False` 受理時は `PipelineSpeculativeFailed` を返して通常確定経路へフォールバックする旨および `SINCRO_PREEMPTIVE_LLM_ENABLED=false` 推奨、ならびに URL 末尾 `/v1` 正規化を明記する。

## 変更範囲

- `sincromisor-server/text-processor/src/text_processor/TextProcessor/TextProcessorWorker.py`
- `sincromisor-server/text-processor/src/text_processor/worker_client.py`
- `sincromisor-server/text-processor/tests/`
- `Docker/text-processor/Dockerfile`
- `documents/design/backend/services/text-processor.md`
- `examples/compose.env`
- 今回は行わないこと: WebSocket プロトコル語彙の破壊的変更（現行 `PipelineSpeculativeFailed` の `reason="failed"` を使用）。

## 確認方法

- `uv run --group dev --group text-processor pytest sincromisor-server/text-processor/tests`
- `uv run --group dev ruff check sincromisor-server/text-processor`
- `npm run infra:test`
- `npm run tasks:check:structure`
- `npm run check:md`

## 関連

- 関連タスク: [チャットバックエンド切替](../task-261228000424-text-processor-chat-backend-switching/task.md)、[hermes-agent workerバックエンド](../task-261228000432-chat-worker-backend-hermes-adapter/task.md)、[投機的LLM生成](../../performance/task-261227045756-preemptive-llm-generation/task.md)

## 確認結果

- text-processor の単体テスト 136 件通過。整形後の対象テスト 70 件も通過。
- Ruff の変更対象は通過。サービス全体には今回の変更範囲外の既存モジュール名 `N999` エラー4件が残る。
- インフラ単体テスト 20 件、構造検査、Markdown 検査は通過。
- コメント点検: PASS。投機失敗通知とURL正規化の意図を明記した。
