# バックエンドサービス: TextProcessor

## 要約

- TextProcessorは認識テキストから応答テキスト、チャットメッセージ、テロップ情報を生成する下流サービスである。
- `talk_mode`によりパスと応答方針が変わる。
- テキスト / テロップの出力はフロントエンドRTC契約にも影響する。

## シンクロの読み上げ単位

`SINCRO_PROCESSOR_SEGMENTATION` の既定値は `sudachi` で、形態素解析用の辞書を初回利用時に読み込む。`punctuation` では辞書を読み込まず、句読点と改行で分ける。区切りがない文も `SINCRO_PROCESSOR_SEGMENT_MAX_CHARS`（正の整数、既定48文字）で分ける。記号だけの区間は履歴に残し、合成には送らない。チャットの分割方式には影響しない。

## 対象範囲

- 対象
    - TextProcessorサービス境界
    - `chat` / `sincro`モード
    - ChatMessage / テロップ生成との接続点
- 非対象
    - LLM提供元の詳細設定
    - 音声合成処理

## 責務

- SpeechRecognizerの結果を受け取る。
- [音声パイプライン契約](../../contracts/audio-pipeline-websocket.md) に従い、認識文の有効性をWebSocket入力時に検証する。
- `talk_mode`に応じて応答テキストを生成する。
- `ChatMessage`とテロップ / 音声合成への入力を組み立てる。
- 必要に応じて `expression_code`を抽出し、本文から制御記号を除去する。

## チャットバックエンドの抽象とデプロイ時切替

Go調停器は通常、確定認識だけを文章処理へ送り、履歴を複製して応答照合用に保持する。投機的LLM生成が有効な `chat` 接続では、休止検出時の暫定認識を `confirmed=false`・新規 `attempt_id` で先行送信する。`ChatTextProcessorWorker` は使用する `ChatBackendClient` の `supports_speculative` 属性をそのまま引き継ぎ、`supports_speculative=True` のバックエンド（`specialist` / `family`）のみ投機要求を受理する（`supports_speculative=False` のバックエンドや `sincro` モードの `PokeTextProcessorWorker` は `confirmed=false` を無視する）。

`chat` 接続は `text_processor.chat_backend_factory.create_chat_worker` を介してバックエンドクライアントと共通ワーカー `text_processor.chat_worker.ChatTextProcessorWorker` を組み立てる（`text_processor.mastra_worker.MastraTextProcessorWorker` は Mastra 向けの互換ラッパー）。デプロイ時の環境変数 `SINCRO_CHAT_BACKEND`（`--chat-backend`、既定 `specialist`）で以下を切り替える。設定サンプルの正本は [examples/env/chat.env](../../../../examples/env/chat.env)（`SINCRO_PROCESSOR_WORKER_API_KEY` は [examples/env/secrets.env](../../../../examples/env/secrets.env)）、受け渡しは [compose/text-processor.yml](../../../../compose/text-processor.yml)、解析は [TextProcessorProcessArgument.py](../../../../sincromisor-server/text-processor/src/text_processor/models/TextProcessorProcessArgument.py) である。

| バックエンド | 接続先・エージェント設定                                                                                                                             | 話者情報伝播                                                              | 投機的生成 | 備考                             |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------- | -------------------------------- |
| `specialist` | `SINCRO_PROCESSOR_MASTRA_URL` / `SINCRO_PROCESSOR_MASTRA_TOKEN` / `SINCRO_PROCESSOR_MASTRA_AGENT_ID`                                                 | なし（既存HTTP契約を維持）                                                | 対応       | 既定（`sincromisor-character`）  |
| `family`     | `SINCRO_PROCESSOR_MASTRA_URL` / `SINCRO_PROCESSOR_MASTRA_TOKEN` / `SINCRO_PROCESSOR_FAMILY_AGENT_ID`                                                 | `X-Sincro-Speaker-Id` / `X-Sincro-Speaker-Name` / `X-Sincro-Speaker-Role` | 対応       | 既定 `sincromisor-family`        |
| `worker`     | `SINCRO_PROCESSOR_WORKER_URL` / `SINCRO_PROCESSOR_WORKER_MODEL` / `SINCRO_PROCESSOR_WORKER_API_KEY` / `SINCRO_PROCESSOR_WORKER_STREAM_TOOL_PROGRESS` | なし（`X-Session-Id` / `user` で会話識別）                                | 非対応     | OpenAI 互換（`hermes-agent` 等） |

- 未知の `SINCRO_CHAT_BACKEND` や不正な `SINCRO_PROCESSOR_WORKER_STREAM_TOOL_PROGRESS` は起動時の引数検証で拒否する。選択バックエンドに必要な接続設定（トークン、URL、エージェント ID、モデル名等）の欠落・不正は `/chat` 接続時に明示エラーで拒否するため、チャット設定を使わない `sincro` 単独起動を妨げない。
- `family` 選択時は `TextProcessorRequest.request_message.speaker_id` を `X-Sincro-Speaker-Id` ヘッダー（英数字・`:`・`-`・`_` の 1〜64 文字）へ伝播し、未指定・空値・汎用値（`user` 等）・許可文字種外の値は既定ユーザー `local-default` へ正規化する。`speaker_name` は制御文字を除去したうえでパーセントエンコードして `X-Sincro-Speaker-Name` へ付与し、未指定・空値時はヘッダーを省略する。あわせて `TextProcessorRequest.speaker_role`（固定語彙 `"admin"` / `"member"` / `"guest"`）を `ChatTurnInput` 経由で受け取り、`X-Sincro-Speaker-Role` ヘッダーへ転送する（`specialist` / `worker` バックエンドと `sincro` モードには付与しない）。

### Mastraチャットの完了と失敗

`specialist` および `family` の両バックエンドは共通の `MastraClient` を使い、[AgentServerのHTTP契約](agent-server.md#pythonから使うhttp契約)に従い、新しい発話だけを固定resource `sincromisor-local` と `sincromisor:${session_id}` thread へ送る。

- `text-delta.payload.text`だけを句単位で配信する。表情コードは共通結果モデルへ委ね、ツール・推論・途中ステップは読み上げない。
- `finish`の理由 `stop`、`isContinued: false`、続く `[DONE]`が揃ってから未完の末尾のテキストを渡し、履歴を一度だけ確定する。異常理由・取消・不正入力・途中EOFでは確定しない。
- HTTP接続と無受信待ちは30秒、生成全体の上限と会話の自動再試行は設けない。ツール待ちにも同じ無受信上限が適用される。[AgentServerのMCP設定](agent-server.md)は待ち時間を最大20秒に制限する。

- チャットワーカーがWebSocket接続ごとに1つのClientSessionをイベントループ上で生成し、連続発話でHTTPプールを再利用する。発話の応答だけを都度解放し、受信・生成処理を回収してからSessionを閉じる。threadは要求のsession_idから決定する。
- 共通のWebSocket接続処理が非同期生成器とHTTP応答を所有する。切断と送信失敗でMastraの取消がllama-serverへ伝わり、生成スロットが停止する。

### workerバックエンド（OpenAI互換 / hermes-agent）の完了と失敗

`worker` バックエンドは `text_processor.worker_client.WorkerClient` を使い、外部または任意配備の OpenAI 互換 API（例: `hermes-agent`）へ `POST <SINCRO_PROCESSOR_WORKER_URL>/v1/chat/completions`（URL末尾の `/v1`、`/v1/chat/completions`、スラッシュの有無を正規化）で接続する。

- リクエスト JSON には `model`（既定 `hermes-agent`）、`messages`（新規ユーザー発話のみ）、`stream: true`、`stream_tool_progress`（既定 `false`、ツール実行進捗の読み上げ混入を抑止）、`user: "sincromisor:<session_id>"` を設定する。HTTP ヘッダーには `Accept: text/event-stream`、`X-Session-Id: <session_id>` を付与し、`SINCRO_PROCESSOR_WORKER_API_KEY` 設定時のみ `Authorization: Bearer <key>` を送る（自動リダイレクトは無効化し、認証ヘッダーの誤転送を防ぐ）。
- SSE の `choices[0].delta.content` の非空文字列だけを `SpeechPhrases` へ流し、ツール呼び出しや推論フィールド、空 `choices`（usage 通知等）、SSE コメント行は読み上げない。
- `finish_reason == "stop"` と続く `data: [DONE]` の両方が揃った場合のみ未完の末尾を配信して確定する。`finish_reason == "length"` 等の非 `stop` 終了、SSE エラーチャンク（`error` フィールド）、HTTP 非 2xx、接続失敗、不正 JSON、途中 EOF、無受信タイムアウト（接続・読取りとも既定 30 秒）、Barge-in / 接続切断による取消では確定せず、HTTP ストリームを閉じて後続へ失敗または取消を伝える。
- 自律ツール実行の副作用を防ぐため `supports_speculative = False` を宣言し、Go 調停器からの暫定投機要求（`confirmed=false`）では HTTP 要求を送信せず `PipelineSpeculativeFailed`（`reason="failed"`）を返し、通常確定経路へ戻す。`SINCRO_PREEMPTIVE_LLM_ENABLED=false` を推奨する。
- 接続先 URL、API キー、応答本文、外部エラー詳細の自由文は、例外メッセージおよび `agent_stream` 診断ログへ露出させない。

### 読み上げの分割

一応答ごとの `SpeechPhrases` が受信境界に依存せず本文をまとめる。最初の句読点ではすぐ配信し、後続の読点・カンマでは保留本文が8文字以上になった自然な区切りで配信する。句点・疑問符・感嘆符では長さによらず配信する。句読点は本文に残す。

数字直後の半角ピリオド・カンマは次の一文字を待ち、両側が数字なら小数・桁区切りとして保持する。先頭の表情コードは分割せず共通モデルへ渡す。文字数や時間だけで単語途中を切る上限は設けず、句読点のない文は自然な区切りまたは正常SSE終端まで待つ。保留中の短い読点句も、異常・取消時には末尾として配信しない。

## 再生待ち中の接続維持

RTCは、合成要求の枠待ちなどで次の文章結果を配送できない間、WebSocketの読み取りを止める。
Goは文章処理接続でフレームを読める間、20秒間隔でPingを送り、20秒以内に応答を得られなければ接続異常として通知する。
読み取りが結果配送へ移った時点で、配送前のPingの応答期限は判定に使わなくなる。配送後の監視には新しいPingを使う。
接続終了時には受信と監視の両方を回収する。

Python側のUvicornはPingを送信し、再生待ちで遅れるPongを許容するため `ws_ping_timeout=None` を指定する。

## インターフェース

- 下流との契約
    - `documents/design/contracts/audio-pipeline-websocket.md`
- フロントエンドから見える契約
    - `documents/design/contracts/frontend-rtc.md`

## 変更時の確認

- `ChatMessage`のフィールドを変える場合はフロントエンドRTC契約と `src/features/rtc/rtcMessage.ts`を確認する。
- `expression_code`の値域や意味を変える場合はキャラクター動作とUI表示を確認する。
- `talk_mode`を追加する場合はフロントエンド設定、Goパイプライン調停器のパス、TextProcessor経路を同時に更新する。

## 運用ログ

Poke・Mastraとも共通ワーカーが新規入力、送信済み応答断片、確定結果をJSONLへ記録する。累積履歴は出力しない。`SINCRO_LOG_CONVERSATION_ENABLED=false`では本文イベントを止め、処理時間と成功・失敗・取消を残す。送信失敗と取消は確定扱いせず、Mastraの機能用履歴は変更しない。
書式・例外情報・設定反映は[ログ基盤](../../infrastructure/logging.md#pythonのjsonl出力)を参照する。

## 内部処理の診断

`agent_stream`はHTTP応答、SSEの正常終端、予期しないEOF、リモートエラー/中断、取消、時間切れを区別し、選択バックエンド種別（`backend`: `specialist` / `family` / `worker`）、会話ID、処理時間を残す（`worker` では `http_status` と正規化済み `finish_reason` も記録する）。WebSocket送信の失敗は処理段階 `send`と相手 `rtc`を付ける。URL、認証値、外部応答や例外の自由文は記録しない。失敗の伝播と会話内容の記録切替は維持する。

`agent_stream` と `conversation_processing` の `ttft_ms` は、それぞれHTTP要求開始とワーカー処理開始から最初の非空テキスト断片（Mastra の `text-delta`、または `worker` の `choices[0].delta.content`）受信までのミリ秒を表す。空応答、失敗、取消などで未到達の場合は `null` とし、到達後の失敗・取消では計測済みの値を保持する。チャットバックエンド以外の処理では `null` とする。既存の `response_time`（最初の応答送信完了までの秒数）、`query_time`（処理全体の秒数）と区別して記録する。

## 発話取消と投機的LLM生成

受信と生成を分離し、対象試行の取消時は実行中の応答タスクとHTTP/SSE応答を閉じる。接続を維持して次の要求を処理する。

`supports_speculative=True` のチャットワーカー（`specialist` / `family` の Mastra クライアント）は `confirmed=false` の投機要求を受理すると、`X-Sincro-Speculative-Id: <session_id>:<attempt_id>` ヘッダー付きで AgentServer へ要求を送り、確定採用前には Mastra の会話履歴を永続化させない。

- Go から `PipelineCommitControl`（`control="commit"`）を受信した場合、キュー待機中の投機要求は通常確定要求へ昇格し、実行中の投機要求は HTTP 200 ヘッダー到達後に、完了済みの投機要求は即時に `POST /api/sincro/speculative/commit` を送信する。
- 完了済みの未採用投機に対して `PipelineCancelControl` を受信した場合は `POST /api/sincro/speculative/discard` を送信する。次の要求処理を開始する前に進行中の `commit` / `discard` HTTP 呼び出しを完了させて順序を直列化する。
- 未コミットの投機要求が生成段階（`stage="generate"`）で失敗した場合のみ `PipelineSpeculativeFailed` を Go へ返して WebSocket 接続を維持し、確定時の通常経路へフォールバックさせる。採用後の失敗や WebSocket 送信失敗（`stage="send"`）は従来どおり接続異常とする。

通信の破壊的変更は[音声パイプライン契約](../../contracts/audio-pipeline-websocket.md)を参照する。

## 参照

- [音声パイプラインのWebSocket契約](../../contracts/audio-pipeline-websocket.md)
- [フロントエンドのRTC契約](../../contracts/frontend-rtc.md)
- [家族長期記憶と3種のチャットバックエンド](family-memory-and-chat-backends.md)（`specialist` / `family` / `worker` のデプロイ時切替と OpenAI 互換接続の目標設計）
- [ADR-261228 3種のチャットバックエンド切替と家族キャラクター長期記憶](../../decisions/ADR-261228-chat-agent-backends-and-family-memory.md)
- `documents/design/archive/legacy-flat/backend_text_processor.md`
