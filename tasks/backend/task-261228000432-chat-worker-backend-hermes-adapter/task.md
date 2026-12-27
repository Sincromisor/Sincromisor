# hermes-agent向け作業エージェントバックエンドと任意配備を追加する

## 背景 / 目的

[text-processorチャットバックエンド切替](../task-261228000424-text-processor-chat-backend-switching/task.md) で整備したバックエンド抽象に対し、第 3 の顔である「作業エージェント」として `hermes-agent` などの OpenAI 互換 API サーバー（`/v1/chat/completions`）へ接続する `worker` バックエンドと、既定構成を汚さない任意配備設定を追加する（根拠: ユーザー要求および既定最小構成維持の制約）。

`hermes-agent` の API サーバーはデフォルトでツール実行進捗を本文ストリームへ混入させる仕様があり、音声読み上げパイプラインへそのまま流すと内部状態を読み上げてしまうため、音声向けの出力抑止と安全な終了判定が必要である。

## 完了条件（受け入れ条件）

- [x] `text-processor` に OpenAI 互換 SSE ストリーミングクライアント（`worker` バックエンド）を実装し、`POST /v1/chat/completions`（`stream: true`、および設定可能な `stream_tool_progress: false` 等の音声向けオプション）から本文デルタのみを取り出して既存の句単位配信（`SpeechPhrases`）へ接続できること。
- [x] `worker` バックエンドでは自律ツール実行の副作用を防ぐため `supports_speculative = False` とし、投機要求（`confirmed=False`）を安全に無視すること。
- [x] HTTP 接続・無受信タイムアウト、正常終端（`finish_reason == "stop"` と `[DONE]`）、異常終端（`length`・エラー・途中 EOF）、および Barge-in / 接続切断時の HTTP ストリーム取消を既存の診断ログ（`ttft_ms` 含む、本文・秘密情報なし）へ統合していること。
- [x] `worker` 接続先の URL・API キー（任意）・モデル名・音声向けオプションを `TextProcessorProcessArgument`、[compose/text-processor.yml](../../../compose/text-processor.yml)、[examples/compose.env](../../../examples/compose.env) へ追加し、既定の `full,chat`（`specialist`）起動へ一切影響を与えないこと。
- [x] 任意プロファイルまたは外部 `hermes-agent` サーバーへ接続する導入・設定手順を [text-processor.md](../../../documents/design/backend/services/text-processor.md) と [compose.md](../../../documents/design/infrastructure/compose.md) へ同期していること。

## 設計判断

- 外部境界（環境変数・配備）の正本対応:
    - 設定サンプル: [examples/compose.env](../../../examples/compose.env)（`worker` 用の接続先・モデル・認証設定は任意項目とし、既定 `specialist` では未設定で起動できる）
    - 受け渡し: [compose/text-processor.yml](../../../compose/text-processor.yml)
    - 消費: `text-processor` の `worker` バックエンドクライアント
- `hermes-agent` 本体はコンテキスト要件（64,000 トークン以上）や自律実行権限の面から、既定の `full,chat` プロファイルには同梱せず、外部管理または任意プロファイルで接続する位置付けとする。
- `worker` バックエンドのセッション識別は、接続先サーバーのセッション管理仕様（設計文書で確定したヘッダーまたは `user` / セッションパラメータ）に従い、接続中の `session_id` を紐付ける。

## スコープ境界

- **対象**:
    - `sincromisor-server/text-processor/` の OpenAI 互換（`hermes-agent` 向け）クライアント、ワーカー登録、引数モデル
    - `sincromisor-server/text-processor/tests/` のモック SSE サーバー／固定データを用いた単体テスト
    - `compose/text-processor.yml`、`examples/compose.env`、必要に応じた任意 Compose 定義
    - `documents/design/backend/services/text-processor.md`、`documents/design/infrastructure/compose.md`
- **非対象**:
    - `hermes-agent` 本体のフォーク・改修
    - `hermes-agent` の既定 `full,chat` プロファイルへの組み込み
    - 既定 `gemma-4-E2B-it`（4096 コンテキスト）での `hermes-agent` 実稼働保証

## 実装方針

- [mastra_client.py](../../../sincromisor-server/text-processor/src/text_processor/mastra_client.py) と同様の `aiohttp.ClientSession` ライフサイクル、`aclosing` による確実な解放、厳格な SSE パースと例外分類パターンを踏襲する。
- `worker` バックエンドで API キーを扱う場合も、URL・ログ・例外メッセージへ認証値を露出させない。

## テスト

`sincromisor-server/text-processor/` で次を実行する。

```sh
uv run --no-config --group text-processor ruff check sincromisor-server/text-processor
uv run --no-config --group text-processor ruff format --check sincromisor-server/text-processor
uv run --no-config --group text-processor ty check sincromisor-server/text-processor
uv run --no-config --group text-processor pytest sincromisor-server/text-processor/tests
```

追加テスト（モック OpenAI 互換 SSE 応答）で以下を検証する。

- 正常ストリーミング（`delta.content` 結合、`finish_reason: "stop"` + `[DONE]`）、`stream_tool_progress: false` のリクエスト付与、`ttft_ms` 記録。
- `finish_reason: "length"`、途中 EOF、HTTP エラー、無受信タイムアウト、取消時のストリーム切断。
- `supports_speculative = False` により `confirmed=False` 要求が投機実行されないこと。

あわせてリポジトリルートで `npm run tasks:check:structure`、`npm run infra:test:compose`、Prettier、`npm run tasks:fixlinks -- --check` を実行する。

## ドキュメント同期の要否

要。`worker` バックエンドの契約・設定項目・任意配備手順を [text-processor.md](../../../documents/design/backend/services/text-processor.md) と [compose.md](../../../documents/design/infrastructure/compose.md) へ同期する。

## 関連

- 依存タスク: [text-processorチャットバックエンド切替](../task-261228000424-text-processor-chat-backend-switching/task.md)
- 関連タスク: [3種のチャットバックエンド切替と家族キャラクター長期記憶の設計・ADR](../../documentation/task-261228000414-chat-agent-backends-and-family-memory-design/task.md)

## 確認結果

- `uv run --group dev ruff check sincromisor-server/text-processor/src/text_processor/chat_backend.py sincromisor-server/text-processor/src/text_processor/chat_backend_factory.py sincromisor-server/text-processor/src/text_processor/worker_client.py sincromisor-server/text-processor/src/text_processor/models/TextProcessorProcessArgument.py sincromisor-server/text-processor/tests`: PASS（変更・新規ファイルおよびテスト一式で警告なし）
- `uv run --group dev ruff format --check sincromisor-server/text-processor`: PASS（25 files already formatted）
- `uv run --group dev --group text-processor ty check sincromisor-server/text-processor`: PASS
- `uv run --group dev --group text-processor pytest sincromisor-server/text-processor/tests`: PASS（130 passed）
- `npm run infra:test:compose`: PASS（16 passed）
- `docker compose --env-file examples/compose.env config --quiet`: PASS（既定 `full,chat` および `COMPOSE_PROFILES=full` とも構文・変数解決 OK）
- `npm run tasks:check:structure`: PASS（`backend-structure: strict=4, warnings=0, failures=0`）
- `node_modules/.bin/prettier --check documents/design/backend/services/text-processor.md documents/design/infrastructure/compose.md tasks/backend/task-261228000432-chat-worker-backend-hermes-adapter/task.md`: PASS
- `npm run tasks:fixlinks -- --check`: PASS
- コメント点検: PASS（`source-comments.md` に照らし、新規・変更ファイル全体で責務境界、リソース所有権、タイムアウト・リダイレクト抑止・秘匿条件の意図を確認済み）
- 未実行事項: 実 `hermes-agent` サーバーに対する結合疎通確認はローカル単体検証スコープ外（モック OpenAI 互換 SSE サーバーで契約・異常系・取消を検証済み）。
