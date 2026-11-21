# バックエンドサービス: TextProcessor

## 要約

- TextProcessorは認識テキストから応答テキスト、チャットメッセージ、テロップ情報を生成する下流サービスである。
- `talk_mode`によりパスと応答方針が変わる。
- テキスト / テロップの出力はフロントエンドRTC契約にも影響する。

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
- `talk_mode`に応じて応答テキストを生成する。
- `ChatMessage`とテロップ / 音声合成への入力を組み立てる。
- 必要に応じて `expression_code`を抽出し、本文から制御記号を除去する。

## Mastraチャットの完了と失敗

Go調停器は確定認識だけを文章処理へ送り、履歴を複製して応答照合用に保持する。暫定認識はフロントの表示更新だけに用い、文章処理への転送と照合用保持を行わない。Python側も確定していない要求には応答しない。

`chat`は `text_processor.mastra_worker.MastraTextProcessorWorker`を使う。`SINCRO_PROCESSOR_MASTRA_URL`、
`SINCRO_PROCESSOR_MASTRA_TOKEN`、`SINCRO_PROCESSOR_MASTRA_AGENT_ID`はComposeからプロセス引数へ渡す。
トークンが空ならchat接続時に失敗するため、Mastraを使わない `sincro`の起動を妨げない。

- [AgentServerのHTTP契約](agent-server.md#pythonから使うhttp契約)に従い、新しい発話だけを固定resource `sincromisor-local`と `sincromisor:${session_id}` threadへ送る。
- `text-delta.payload.text`だけを句単位で配信する。表情コードは共通結果モデルへ委ね、ツール・推論・途中ステップは読み上げない。
- `finish`の理由 `stop`、`isContinued: false`、続く `[DONE]`が揃ってから未完の末尾のテキストを渡し、履歴を一度だけ確定する。異常理由・取消・不正入力・途中EOFでは確定しない。
- HTTP接続と無受信待ちは30秒、生成全体の上限と会話の自動再試行は設けない。ツール待ちにも同じ無受信上限が適用される。[AgentServerのMCP設定](agent-server.md)は待ち時間を最大20秒に制限する。

- MastraのWorkerがWebSocket接続ごとに1つのClientSessionをイベントループ上で生成し、連続発話でHTTPプールを再利用する。発話の応答だけを都度解放し、受信・生成処理を回収してからSessionを閉じる。threadは要求のsession_idから決定する。
- 共通のWebSocket接続処理が非同期生成器とHTTP応答を所有する。切断と送信失敗でMastraの取消がllama-serverへ伝わり、生成スロットが停止する。

### 読み上げの分割

一応答ごとの `SpeechPhrases` が受信境界に依存せず本文をまとめる。最初の句読点ではすぐ配信し、後続の読点・カンマでは保留本文が8文字以上になった自然な区切りで配信する。句点・疑問符・感嘆符では長さによらず配信する。句読点は本文に残す。

数字直後の半角ピリオド・カンマは次の一文字を待ち、両側が数字なら小数・桁区切りとして保持する。先頭の表情コードは分割せず共通モデルへ渡す。文字数や時間だけで単語途中を切る上限は設けず、句読点のない文は自然な区切りまたは正常SSE終端まで待つ。保留中の短い読点句も、異常・取消時には末尾として配信しない。

## 再生待ち中の接続維持

RTCは合成の未完了要求が8件に達すると、再生に追従して終端を受けるまで次の文章結果の受信を待つ。
その間は同じ接続のPongも遅れるため、TextProcessorのUvicornでは `ws_ping_timeout=None` を指定する。
Pingの送信間隔は既定の20秒を維持し、受信再開後にPongへ応答できる接続を遅延だけで切断しない。
通信エラー、明示Close、RTCセッション終了、上記HTTPの期限は維持する。
無応答の接続をPong期限で検知することはできず、通信層の異常検出まで接続が残る場合がある。
この設定は文章処理だけに適用し、音声合成側の受信抑制に連動した監視は変更しない。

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

`agent_stream`はHTTP応答、SSEの正常終端、予期しないEOF、リモートエラー/中断、取消、時間切れを区別し、会話IDと処理時間を残す。WebSocket送信の失敗は処理段階 `send`と相手 `rtc`を付ける。URL、認証値、外部応答や例外の自由文は記録しない。失敗の伝播と会話内容の記録切替は維持する。

## 参照

- `documents/design/contracts/audio-pipeline-websocket.md`
- `documents/design/contracts/frontend-rtc.md`
- `documents/design/archive/legacy-flat/backend_text_processor.md`
