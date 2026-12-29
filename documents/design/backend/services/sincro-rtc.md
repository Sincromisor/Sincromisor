# バックエンドサービス: sincro-rtc

## 要約

- `sincro-rtc`はPionによるWebRTCシグナリングAPIとRTCセッションを提供する通常の入口サービスである。
- 1セッションの通信資源はRTC層、会話状態はGoパイプライン調停器、翻訳接続と再生順序はRTCセッションが所有する。
- フロントとの通信は[フロントエンドのRTC契約](../../contracts/frontend-rtc.md)、下流4サービスとの通信は[音声パイプラインWebSocket契約](../../contracts/audio-pipeline-websocket.md)を正本とする。

## 対象範囲

- 対象
    - [`cmd/sincro-rtc`](../../../../sincromisor-server/sincro-rtc/cmd/sincro-rtc)
    - [`internal`](../../../../sincromisor-server/sincro-rtc/internal)以下のPionセッション、シグナリング、音声処理、会話パイプライン
- 非対象
    - 下流サービス内部の推論処理
    - 契約文書を正本とする送受信データ詳細

## 責務境界

| 境界             | 所有パッケージ                                                                                                                                                                                                                                                                                                                                | 責務                                                                                                                                                                                                                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 起動処理         | [`cmd/sincro-rtc`](../../../../sincromisor-server/sincro-rtc/cmd/sincro-rtc)、[`internal/config`](../../../../sincromisor-server/sincro-rtc/internal/config)                                                                                                                                                                                  | 設定と外部実行ファイルを検証し、共有Pionネットワーク、各登録簿、HTTP提供を順に構築する。終了時は`draining`公開、Consul解除、共有資源、HTTPの順に終了処理を調停する。                                                                                                                                    |
| 認証ストア・API  | [`internal/auth`](../../../../sincromisor-server/sincro-rtc/internal/auth)                                                                                                                                                                                                                                                                    | `modernc.org/sqlite`によるWALモード・権限`0600`のユーザー・Passkey・セッション・招待永続化、`go-webauthn`と有界TTLチャレンジストアによるPasskey認証・セッションCookie（`sincro_session`）・CSRF防御・管理者ユーザー管理HTTP API（`/api/v1/auth/*`・`/api/v1/admin/*`）、およびホスト向けCLIを所有する。 |
| シグナリング     | [`internal/signaling`](../../../../sincromisor-server/sincro-rtc/internal/signaling)、[`offer`](../../../../sincromisor-server/sincro-rtc/internal/signaling/offer)                                                                                                                                                                           | `config`、`offer`、`candidate`、`statuses`、静的配信を提供する。Offer登録簿は重複要求、候補収集、容量、完了値と終了を示す記録の期限を所有する。                                                                                                                                                         |
| RTCセッション    | [`internal/rtc`](../../../../sincromisor-server/sincro-rtc/internal/rtc)、[`network`](../../../../sincromisor-server/sincro-rtc/internal/rtc/network)                                                                                                                                                                                         | ManagerとSessionがPeerConnection、トラック、ICE再接続、終了処理を所有する。ネットワークは全セッション共有のPion APIとUDP4ソケットを所有する。                                                                                                                                                           |
| DataChannel      | [`internal/rtc/datachannel`](../../../../sincromisor-server/sincro-rtc/internal/rtc/datachannel)                                                                                                                                                                                                                                              | `text_ch`と`telop_ch`の送受信データ検証、有限キュー、送信、送信待ちデータ量超過時の終了判断を所有する。                                                                                                                                                                                                 |
| 入出力音声       | [`internal/media/input`](../../../../sincromisor-server/sincro-rtc/internal/media/input)、[`output`](../../../../sincromisor-server/sincro-rtc/internal/media/output)、[`synthdecode`](../../../../sincromisor-server/sincro-rtc/internal/media/synthdecode)、[`playback`](../../../../sincromisor-server/sincro-rtc/internal/media/playback) | 入力RTPの並べ替え・Opus復号・PCM変換、会話PCM区間の検証・再バッファと完全音声コンテナのPCM復号、送信時計・Opus符号化・発話キュー、既定再生素材の成功時だけの共有を分担する。                                                                                                                            |
| 会話パイプライン | [`internal/pipeline`](../../../../sincromisor-server/sincro-rtc/internal/pipeline)                                                                                                                                                                                                                                                            | 下流4サービスを同一世代で接続し、確認済み履歴、発話途中の状態、入力キュー、失敗時の一括再初期化を所有する。子パッケージがクライアント、探索、MessagePack境界を分担する。                                                                                                                                |
| 音声翻訳         | [`internal/translate`](../../../../sincromisor-server/sincro-rtc/internal/translate)                                                                                                                                                                                                                                                          | 翻訳サービスの探索、初期化、PCM送信とMessagePackイベント受信を担当する。終了通知の前に受付済みPCMを排出する。                                                                                                                                                                                           |
| 観測             | [`internal/observability`](../../../../sincromisor-server/sincro-rtc/internal/observability)                                                                                                                                                                                                                                                  | プロセス固有のPrometheus登録簿を構築し、送受信データを受け取らないRecorder境界と固定表示名語彙を提供する。稼働セッション数は作成と終了の所有権移動として記録する。                                                                                                                                      |

## 代表的な処理の流れ

1. 起動処理が設定を検証し、共有UDP4ソケット、観測先、パイプライン生成処理、RTC Manager、Offer登録簿、HTTPサーバーを構築する。
2. シグナリングがOfferを受理し、RTC ManagerがSessionを作成してAnswerとセッションIDを返す。初期Offerの受理直後、`internal/signaling` の `GPUCoordinator` が `talk_mode` と認識器配置に応じて下流GPUサービスへ非同期・短タイムアウト（2秒）・ベストエフォートで先読み復帰（`POST .../prewarm`）と協調退避（`POST .../offload`）のヒントを送る（`chat`/`sincro` ではGPU `SpeechRecognizer` へ `prewarm` かつ `SpeechTranslator` へ `offload`、`translate` では `SpeechTranslator` へ `prewarm` かつ GPU `SpeechRecognizer` へ `offload`、`echo`/`playback` は送信しない）。ヒント送信はOffer応答やWebRTC接続を待たせず、終了時は進行中の通知を中断・回収する。
3. 通常モードの受信トラックは入力音声処理を経てPCMとなり、会話パイプラインが下流4サービスへ順に渡す。`echo`は同じ入力処理後に48 kHzへ変換してセッション所有の有界診断バッファへ追加し、既存の送信時計から返却する。`playback`は既定素材を初回Offer時だけ検証・復号して共有し、セッション所有の有限発話キューから繰り返す。どちらもCoordinatorや下流接続は生成しない。
4. `translate` はセッションから `internal/translate` のWebSocketへ直結する。
5. 応答テキストはDataChannel、会話音声はPCM区間の検証・再生バッファ・送信音声処理を経て、全体受信を待たず送信トラックへ戻る。
6. 終了時は新規Offerを拒否しながらConsul登録、Offer、Session、HTTP待受処理を定めた期限内に終了させる。

## 認識要求の結合

世代内の会話状態がExtractorの全入力の単調性を検査し、Recognizerへの未送信差分を保持する。専用の送信処理は未応答がないときだけ先頭を取り出し、送信前に照合へ登録する。応答受理で次の送信を起こすため、テキスト表示やTextProcessorの待機は認識の次要求を止めない。

保留は16発話・PCM合計1MiBまで、単一要求のPCMは1MiBからメタデータ用4KiBを除いた量までとする。MessagePack全体の1MiB制限もクライアントで再検査する。上限超過は既存の異常通知と世代再初期化へ進み、音声を黙って切り捨てない。送信中は別に最大1要求を保持し、取消・送信失敗・再接続では世代処理を終了待機して保留と照合を解放する。

## 試験配置方針

- Goの単体試験は対象パッケージと同じディレクトリに置く。非公開状態の検証が必要な場合は同じパッケージ名を使い、本番要素を公開しない。
- 独立した本番責務を子パッケージへ抽出する場合は、その責務を検証する試験と固定データを対で移す。
- 外部結合試験を別ディレクトリへ置くのは、既存の公開境界だけで起動・操作・検証・終了できる場合に限る。
- 試験を別パッケージや別ディレクトリへ移す目的で、本番の型、関数、状態、試験専用フックを公開しない。公開境界だけで成立しない試験は元のパッケージに残す。
- 実プロセスやブラウザーを所有するRTC統合試験は[`internal/rtcintegration`](../../../../sincromisor-server/sincro-rtc/internal/rtcintegration)に置き、通常の単体試験と生存期間を分ける。

## インターフェース

- 外部契約
    - [フロントエンドのRTC契約](../../contracts/frontend-rtc.md)
- 下流契約
    - [音声パイプラインWebSocket契約](../../contracts/audio-pipeline-websocket.md)
    - [音声翻訳WebSocket契約](../../contracts/speech-translator-websocket.md)

## 設定と配備

- 主な環境変数
    - `SINCRO_PION_MEDIA_UDP_PORT`
    - `SINCRO_PION_PUBLIC_IPV4`
    - `SINCRO_PION_STUN`
    - `SINCRO_PION_FFMPEG_PATH`
    - `SINCRO_RTC_MAX_SESSIONS`
    - `SINCRO_RECOGNIZER_LAYOUT`（設定応答と初回Offerで提供する会話モードを決める）
    - `SINCRO_PION_SERVICE_BIND_HOST`
    - `--translate-mode` / `SINCRO_TRANSLATE_MODE`（既定 `off`、`auto`、`on`）
    - `--translator-host` / `SINCRO_TRANSLATOR_HOST`（既定 `127.0.0.1`）
    - `--translator-port` / `SINCRO_TRANSLATOR_PORT`（既定 `8009`）
    - `--extractor-chat-max-silence-ms` / `SINCRO_EXTRACTOR_CHAT_MAX_SILENCE_MS`（既定 `800`）
    - `--extractor-sincro-max-silence-ms` / `SINCRO_EXTRACTOR_SINCRO_MAX_SILENCE_MS`（既定 `600`）
    - `--barge-in-enabled` / `SINCRO_BARGE_IN_ENABLED`（既定 `false`、`true` または `false`）
    - `--barge-in-min-speech-ms` / `SINCRO_BARGE_IN_MIN_SPEECH_MS`（既定 `200`、範囲 `0..5000`）
    - `--preemptive-llm-enabled` / `SINCRO_PREEMPTIVE_LLM_ENABLED`（既定 `false`、`true` または `false`）
    - `--preemptive-llm-max-concurrent` / `SINCRO_PREEMPTIVE_LLM_MAX_CONCURRENT`（既定 `1`、範囲 `1..16`）
    - `--preemptive-llm-pause-ms` / `SINCRO_PREEMPTIVE_LLM_PAUSE_MS`（既定 `250`、範囲 `50..2000`）
    - `--auth-mode` / `SINCRO_AUTH_MODE`（既定 `disabled`、`disabled` または `passkey`）
    - `--auth-rp-id` / `SINCRO_AUTH_RP_ID`（`passkey` 時必須。`localhost` または DNS ホスト名、IP リテラル不可）
    - `--auth-rp-name` / `SINCRO_AUTH_RP_NAME`（既定 `Sincromisor`）
    - `--auth-origins` / `SINCRO_AUTH_ORIGINS`（`passkey` 時必須。カンマ区切りの許可 Origin、`localhost` 以外は `https://` 必須かつ RP ID とホスト一致）
    - `--auth-db-path` / `SINCRO_AUTH_DB_PATH`（既定 `/var/lib/sincromisor/auth/auth.db`。`disabled` 時は初期化しない）
    - `--auth-agent-server-url` / `SINCRO_AUTH_AGENT_SERVER_URL`（既定 `http://agent-server:4111`。管理者家族記憶プロキシの内部中継先）
    - `--auth-agent-admin-token` / `SINCRO_AGENT_ADMIN_TOKEN`、および `--auth-agent-admin-token-file` / `SINCRO_AGENT_ADMIN_TOKEN_FILE`（既定 `/run/sincromisor-auth/token`。`chat` プロファイル未起動でも起動を妨げず、要求時に未構成なら 503・到達不能なら 502 を返す）
- ホスト運用用 CLI サブコマンド（生トークンは標準出力のみへ返し、構造化ログへ出力しない。`SINCRO_AUTH_ORIGINS` 設定時は `create-bootstrap` / `create-recovery` の出力へ完全 `url=` を併記する）
    - `sincro-rtc auth create-bootstrap [--db-path <path>] [--ttl <duration>]`: アクティブ `admin` が 0 件のときだけ初回管理者登録用ワンタイムトークン（既定 15 分）を発行する。
    - `sincro-rtc auth create-recovery --user-id <id> [--db-path <path>] [--ttl <duration>]`: 既存アクティブユーザー向けの端末復旧トークン（既定 15 分）を発行する。
    - `sincro-rtc auth list-users [--db-path <path>]`: 登録ユーザーの `user_id`・ロール・有効状態・Passkey 件数・表示名を一覧出力する（単独管理者復旧時の `user_id` 確認用）。
    - `sincro-rtc auth revoke-sessions --user-id <id> [--db-path <path>]`: 対象ユーザーの有効セッションを一括失効する。
- セッション清掃・起動失敗診断
    - `SINCRO_AUTH_MODE=passkey` 稼働中は 1 時間間隔で期限切れセッションを定期削除し、終了コンテキストで停止・待機する。
    - 起動・CLI 失敗時は環境値・URL・生トークンを露出せず、`flag`・`error_type` に加えて固定の `detail_code`（および CLI 失敗時は安全な `hint`）を標準エラーの JSONL へ記録する。
- 認証・ユーザー管理 HTTP API（`configs/Caddyfile` が `/api/v1/auth/*`・`/api/v1/admin/*` を `RTCSignalingServer.service.consul:8001` へ転送）
    - `GET/PATCH /api/v1/auth/me`、`POST /api/v1/auth/register/{preview,options,verify}`、`POST /api/v1/auth/login/{options,verify}`（失敗時は 401 統一）、`POST /api/v1/auth/{logout,logout-all}`、`GET/POST/DELETE /api/v1/auth/passkeys`（および `.../options`・`.../verify`。本人削除時は現在セッション以外を失効）
    - `GET/PATCH /api/v1/admin/users`、`DELETE /api/v1/admin/users/{user_id}/passkeys/{credential_id}`（対象ユーザーの全セッションを失効）、`POST /api/v1/admin/users/{user_id}/recovery`、`POST /api/v1/admin/users/{user_id}/revoke-sessions`、`GET/POST/DELETE /api/v1/admin/invites`
    - 家族記憶管理プロキシ（`admin` 専用・許可パス限定）: `GET/POST /api/v1/admin/family-memory/items`、`PATCH/DELETE /api/v1/admin/family-memory/items/{id}`、`GET /api/v1/admin/family-memory/members`、`PUT/DELETE /api/v1/admin/family-memory/members/{userId}` を内部 `agent-server` の `/api/sincro/family-memory/*` へ中継する。ブラウザーの `Cookie` 等を転送せず、内部設定の `Authorization: Bearer <SINCRO_AGENT_ADMIN_TOKEN>`・`X-Sincro-Speaker-Role: admin`・`X-Sincro-Admin-User-Id: <actor_user_id>` のみを付与する。
    - `SINCRO_AUTH_MODE=disabled`（既定）では `GET /api/v1/auth/me` のみ `{ "mode": "disabled", "authenticated": false, ... }` を返し、その他の `/api/v1/auth/*`・`/api/v1/admin/*` は HTTP 404 でフェイルクローズする。
    - `passkey` モードの状態変更 API は `Origin` 完全一致・`Sec-Fetch-Site: same-origin`・`Content-Type: application/json` で CSRF を防御し、認証・管理操作を `event=auth_event`（Cookie・生トークン・チャレンジ・公開鍵生バイト列を含まない）として記録する。
    - RTC シグナリング連携: `config.json` は `authMode`（`"disabled"` / `"passkey"`）を返し、`passkey` 時は `/offer`・`/candidate` にセッション Cookie と CSRF 検証を必須とする。初回 Offer で確定した `(user_id, display_name, role)` を RTC セッションへ固定し、非 `admin` の `echo` / `playback` や他ユーザー所有 `session_id` への更新 Offer・Candidate は HTTP 403、未認証は HTTP 401 で拒否する（`POST .../diagnostics` は認証不要）。
- Docker Compose
    - `compose/sincro-rtc.yml`（名前付きボリューム `sincro-auth-data` を `/var/lib/sincromisor/auth` へマウント）

## 観測と失敗モード

- `/health/ready`と `/statuses`の `sessions` / `ready` / `draining`を確認する。
- Offer更新、代替処理、新規セッション、処理工程段階の構造化ログを確認する。
- 回復したpanicは既存の終了所有者へ渡し、`session_id`・`stage`と有限の`panic_frames`で発生位置を辿る。clientのpanicは終端イベント経由で再初期化ログにも位置を残す。通知はrecover中に同期呼出しし、値・引数・絶対パスは記録しない。
- 無効な候補や遅延した候補は影響が出ないように扱い、セッション上限時は新規作成を429で拒否する。

## 変更時の確認

- Offer / 候補送受信データを変える時は `contracts/frontend-rtc.md`、フロントエンド、モデルを同時更新する。
- セッションの生存期間を変える時は`draining`、終了期限、パイプライン調停器の終了パスを確認する。
- 処理工程接続を変える時はWebSocket契約を確認する。

## 運用ログ

逐次合成要求の初回有効音声フレームをトラックへ正常に書き出した直後に、`event=outbound_first_audio_sent`（info）を要求ごとに1回記録する。
`session_id`、`speech_id`、`request_id`、`generation`で要求を識別する。
経過時間は先頭データ区間（`sequence=0`）の受理を基準に単調時計で計測し、ミリ秒で記録する。

- `buffer_ready_ms` は300msのPCM蓄積または短音声の正常終端までの時間。
- `queue_wait_ms` は先行発話の完了・除去によりキュー先頭になるまでの時間。受理時に先頭なら0となる。
- `first_rtp_ms` は最初の有効音声20msフレームのトラックへの書き込み成功までの時間。

バッファ待ちとキュー待ちは重複し得る。無音、エコー、完成音声再生、再生前の破棄、空PCMの終端、符号化・テロップ投入・書き込み失敗では出力しない。
本文、音声、モーラ内容は記録しない。

音声入出力の失敗は`operation`で`read_rtp`、`decode_opus`、`submit_pcm`、`encode_opus`、`write_rtp`、`read_rtcp`を区別し、`session_id`、安全な`exception_type`と固定分類の`reason`を記録する。出力枠が発話を保持するときだけ`speech_id`を付け、無音・入力枠へ推測のIDを付けない。合成音声の復号失敗は受信済みの`generation`も記録する。エラー原文や音声・SDP・候補アドレスは記録しない。入力EOF・取消と既存のセッション終了理由は変更しない。

標準slogのJSONLで起動・セッション・終了を記録する。既存のsession_id・stage・reasonは構造付き項目のまま維持する。起動失敗は生の引数や設定値を出さず、共通形式で標準エラーへ残す。
内容切替と互換性は[ログ基盤](../../infrastructure/logging.md#rtcagentserverllm)を参照する。

FFmpegの起動確認と復号失敗は `audio_command_failure`として、`stage`、`exit_code`、`outcome`、`duration_ms`、`stderr_diagnostic`、`stderr_truncated`を残す。stderrの先頭64 KiBから既知の原因語だけを固定文へ置換し、未知の原文は保持しない。復号の呼出し元は会話・発話IDを付ける。既存の5秒、入力8 MiB、出力120秒、部分結果破棄とRTC公開エラーは変更しない。Consul登録・解除は段階と成功/失敗を記録し、探索の代替理由は既存の有限分類を維持する。

## 参照

- [フロントエンドのRTC契約](../../contracts/frontend-rtc.md)
- [音声パイプラインWebSocket契約](../../contracts/audio-pipeline-websocket.md)
- [旧Python実装の履歴](../../archive/legacy-flat/backend_sincro_rtc.md)

## 会話音声の逐次出力

VoiceSynthesizerの区間モデルをGoのクライアントで復号し、Coordinatorの世代を付けてSessionへ渡す。
Sessionは世代比較とキュー操作を同じ境界で適用し、`output.Processor`が要求ごとの連続サンプル位置・区間順序・
完了・初期/再開バッファ・モーラ位置を所有する。通常の会話PCMはFFmpegによる全体復号を通さない。
`playback`等の完成音声復号は `synthdecode`に残す。

初期/再開バッファは受信済みPCMの300msとし、PythonがEngineへ指定する先頭0.43秒とは区別する。固定時間の追加待機は行わず、正常終端した短音声は300ms未満でも再生する。不足中は音声・モーラ位置を保ったまま連続トラックの無音を送る。
未再生PCMが300ms以上ある間は次のデータ区間の取り込みを待ち、20ms時計に合わせて再試行する。
最大0.5秒の区間を一つずつ受けるため、通常の先読み量は0.8秒未満となる。8要求がたまってから
長い先頭要求の再生終了を待つことを避け、Coordinatorの5秒配送期限と合成側の生存確認を維持する。
正常終端は待たせず受理する。待機中は世代ロックを解放し、取消・出力終了で解除する。
再試行時にも世代を検査し、古い区間で再生状態を復活させない。
合成要求は未完了8件までとし、満杯なら完了通知で枠が空くまで次の送信を待つ。呼出元の取消・接続終了は送信順と枠の両方の待機を解除する。上限到達だけでパイプラインを再接続しない。

終端受理後だけ末尾の20ms未満を無音で埋める。既存の8要求・120秒相当の未送信PCM上限を維持し、
要求全体にも120秒の上限を設ける。遅延による中止後は同じ要求の遅着を終端まで検証して捨て、再生を復活させない。
世代更新・接続終了ではこの受信状態と未送信音声・テロップをまとめて破棄する。
区間の詳細は [音声パイプライン契約](../../contracts/audio-pipeline-websocket.md#合成音声の区間転送)、
音声時計とテロップは [フロントRTC契約](../../contracts/frontend-rtc.md#返却音声とテロップの同期) を正本とする。

## リアルタイム音声翻訳

[`internal/translate`](../../../../sincromisor-server/sincro-rtc/internal/translate) がConsul探索、初期化とMessagePackイベントの検証、上りPCMの有限FIFOを担当する。
`text_ch` の確立後にWebSocketへ接続し、入力16 kHz PCMを最大25枠保持する。満杯時は最古の枠を破棄する。
出力は単一FIFOの受信順で消化し、24 kHz PCMを連続補間して48 kHzへ変換する。
20 ms枠をRTPへ書き出してから後続テキストを送る。端数は次の音声へ持ち越し、終端だけ無音で埋める。
話し終え後は新規音声を受け付けず、15秒以内に残余を送出する。接続と担当処理はSession終了時に回収する。
提供判定と起動設定の詳細は [SpeechTranslatorサービス設計](speech-translator.md#設定と配備) を参照する。

## 発話取消と割り込み停止（Barge-in）

調停器は世代内の発話・生成試行の取消対象を保持し、文章処理・合成・再生・表示の未送信出力を選択破棄する。再生側は発話取消による合成要求連番の欠番を受理する。

`chat` モードで `--barge-in-enabled=true`（`SINCRO_BARGE_IN_ENABLED=true`）を有効にすると、応答生成中または音声再生中の新規ユーザー発話再開を検知して、発話取消機構のみで進行中の旧応答（LLM生成・TTS合成・出力キュー・未送信テロップ）を割り込み停止する。`sincro` や診断モードでは発火しない。エコーキャンセラーが効きにくい端末での誤割り込みを防ぐため既定は無効（`false`）とする。

誤割り込み抑止のため、次のいずれかを満たした時点で新規ユーザー発話の確定処理より前に同期的に割り込み停止を実行する。

- 暫定認識（`partial_transcript`）: 空白・句読点・記号を除く有効文字数が2文字以上、かつ `SpeechExtractor` の初回パケット（`PRE_ROLL` を含む）を除いた2パケット目以降の累積発話PCMが `--barge-in-min-speech-ms`（既定 200ms）以上であること。
- 確定認識（`confirmed_transcript`）: 有効文字数が1文字以上であること。

アクティブな旧応答が1件以上ある場合のみ割り込み停止を発火し、`text_ch` へ `speech_cancelled` 通知を送ってフロントエンドの口形・テロップを即時停止する。同時に本文を含まない構造化ログ `barge_in_triggered`（`session_id`, `trigger_speech_id`, `cancelled_speech_ids`, `reason`, `count`）を記録する。

通信の破壊的変更は[音声パイプライン契約](../../contracts/audio-pipeline-websocket.md)および[フロントエンドのRTC契約](../../contracts/frontend-rtc.md)を参照する。

## 投機的LLM生成

`chat` モードで `--preemptive-llm-enabled=true`（`SINCRO_PREEMPTIVE_LLM_ENABLED=true`）を有効にすると、暫定認識の到着後に新規抽出差分がない休止期間（`--preemptive-llm-pause-ms`、既定 `250` ms）を経過した時点で、1 発話につき最大 1 回の投機的 LLM 生成（`confirmed=false`）を先行開始する。GPU 資源が限られる環境でのスロット圧迫を防ぐため、既定は無効（`false`）とする。

- **資源上限と確定応答優先**: `rtc.Manager` がプロセス共有の `PreemptiveLimiter` を所有し、プロセス全体で確定応答が 1 件でも生成中（`confirmed_active`）、同時投機上限（`--preemptive-llm-max-concurrent`、既定 `1`）到達時（`concurrency_limit`）、または連続 3 回の失敗・破棄による 30 秒クールダウン中（`cooldown`）は投機を自動スキップして確定応答を最優先する。
- **保留と採用／破棄**: 採用前の応答は `Coordinator` 内の有界バッファ（最大 64 件）へ保留し、`text_ch`・確定履歴・`VoiceSynthesizer` へ送出しない。ターン確定時のテキストが先行入力と厳密一致した場合は `PipelineCommitControl` を送信し、保留分を即座に順次解放する。発話継続（`!Confirmed` 差分到着）・確定テキスト不一致・生成失敗（`PipelineSpeculativeFailed`）・15 秒安全タイムアウト時は、世代再初期化を起こさず `attempt_id` 指定の発話取消と通常確定経路へフォールバックする。
- **観測**: 開始・採用・破棄・スキップの回数と固定理由を本文なしで構造化ログ（`preemptive_llm_started` / `preemptive_llm_adopted` / `preemptive_llm_discarded` / `preemptive_llm_skipped`）へ記録する。
