# フロントエンドのRTC契約

## 要約

- フロントエンドと `sincro-rtc`のWebRTCシグナリング / メディア / DataChannel契約を定義する。
- フロントは `config.json`で接続先、ICE設定、利用できる会話モードを取得し、`offer`と `candidate`をHTTP JSONで送る。
- WebRTC確立後、音声はMediaTrack、テキストは `text_ch`、テロップ・口形同期は `telop_ch`で扱う。
- この契約を変更する場合は、フロントエンドとバックエンドを同時に更新する。

## 生成側・利用側

- 生成側
    - フロントエンド: Offer、ICE候補、音声トラック
    - `sincro-rtc`: 設定、Answer、DataChannel送受信データ、返却音声トラック
- 利用側
    - フロントエンド: 設定、Answer、DataChannel送受信データ、返却音声トラック
    - `sincro-rtc`: Offer、ICE候補、音声トラック

## 互換性方針

- DataChannel名、エンドポイントパス、必須JSONフィールドの変更は破壊的変更として扱う。
- `text_ch`の `expression_code`は任意フィールドとし、欠落時は中立相当として扱う。
- 破壊的変更時はフロントの[RTC実装](../../../sincromisor-frontend/src/features/rtc/)、Goの[シグナリング](../../../sincromisor-server/sincro-rtc/internal/signaling/)と[RTCセッション](../../../sincromisor-server/sincro-rtc/internal/rtc/)、関連する契約テストを同時に更新する。

## エンドポイント・チャネル

| 種別        | 名前                                     | 用途                                        |
| ----------- | ---------------------------------------- | ------------------------------------------- |
| HTTP GET    | `/api/v1/RTCSignalingServer/config.json` | 接続先、ICE設定、利用できる会話モードを返す |
| HTTP POST   | `/api/v1/RTCSignalingServer/offer`       | Offerを受け取りAnswerと `session_id`を返す  |
| HTTP POST   | `/api/v1/RTCSignalingServer/candidate`   | Trickle ICE候補を受け取る                   |
| HTTP GET    | `/api/v1/RTCSignalingServer/statuses`    | セッション数とプロセス受入状態の簡易確認    |
| DataChannel | `text_ch`                                | チャットメッセージ                          |
| DataChannel | `telop_ch`                               | テロップ、モーラ、口形同期                  |
| MediaTrack  | 音声                                     | ユーザー音声送信、合成音声返却              |

通常のPion `sincro-rtc`の`statuses`は`{sessions, session_limit, ready, draining}`を返し、GET以外を
405とする。セッション終了時に登録簿から自動除去するため、状態変更を行う`cleanup` GETは通常契約に含めない。

## DataChannelの接続交渉

- フロントエンドが `RTCPeerConnection.createDataChannel()`を呼び出す開始側であり、バックエンドは同一通信路内の接続交渉で作成されたチャネルを受理する。
- `protocol`は空文字列とする。
- 送受信データはUTF-8 JSONのテキストメッセージとする。バイナリメッセージは契約対象外とする。
- `text_ch`は `ordered: true`かつ再送回数・生存時間を制限しない信頼性を保証するチャネルとする。
- `telop_ch`は `ordered: false, maxRetransmits: 0`の順序を保証しない / 信頼性を保証しないチャネルとする。欠落と順序逆転は正常系として扱い、受信順序を保証しない。
- ICE再接続付き更新Offerは既存の `RTCPeerConnection`に適用し、既存DataChannelを再利用する。新しいチャネルは作成しない。

各送受信データはUTF-8 JSONテキストかつ64 KiB以下とする。`text_ch`は64件FIFOで、満杯時は新規入力を拒否して
セッションを終了する。`telop_ch`は128件FIFOで、満杯時は最古の未送信イベントを破棄してセッションを継続する。
フロントエンドは`telop_ch`の欠落、順序逆転を正常系として扱う。

バックエンドはDataChannelの`bufferedAmount`が1 MiB以上なら送信を抑制し、256 KiB以下への復帰を最大5秒待つ。
時間切れ、信頼性を保証する`text_ch`の送信失敗、チャネル終了はセッションエラーとする。信頼性を保証しない`telop_ch`の
単発送信失敗は該当イベントだけを破棄する。

## 送受信データ

**破壊的変更（本文の意味）**: 通常会話モード（`chat` / `sincro`）の `text_ch` では、`message_type="user"` かつ `message=""` の認識更新が同じメッセージIDの暫定字幕の取り消しを表す。受信側は該当する履歴表示を削除し、新規の空欄を作らない。`sincro` では接続世代と発話IDで対応する表示を照合する。既存のJSON形式を維持し、RTCとフロントエンドを同時更新する。

### 返却音声とテロップの同期

返却音声は48 kHzモノラルPCMを20 ms / 960サンプル単位でOpus符号化した連続トラックである。
バックエンドのセッション所有時計はブラウザ音声入力の有無に依存せず動作し、合成発話がない期間も無音フレームを送る。
スケジューラ遅延で期限切れになった無音は一括送信せず破棄する。有効な合成発話の遅延が250 msを超えた場合は、
その発話の残音声と未送信テロップを中止し、次発話を20 ms間隔で再開する。
破棄した20 ms格納先は次のRTPパケットの時刻とシーケンス番号の欠落へ反映し、その後の送信パケットは
再び960時刻刻み / 1シーケンス番号ずつ進む。

会話音声はPythonから受信したPCM区間を同じトラックへ順次載せる。各合成要求の開始と受信不足後の再開では、
300ms（Engineの先頭区間長、20ms枠15個）をためる。正常終端を受理した短い要求は、この量に満たなくても開始・再開する。
受信不足中はトラックの無音を送り、発話内のサンプル位置とモーラは進めない。20ms未満の端数は次区間へ持ち越し、
正常終端の最後の枠だけを無音で埋める。生成が継続的に遅い場合の無音中断を防ぐ保証ではない。
同じ発話IDに続くテキスト増分は前要求のサンプル数を引き継ぎ、区間境界で時刻をリセットしない。
受信順序・完了の内部契約は [音声パイプライン契約](audio-pipeline-websocket.md#合成音声の区間転送) を参照する。
ブラウザーのMediaTrackの形式は維持する。

**破壊的変更**として、`telop_ch` にモーラ列が空の合成要求用の区間通知を加える。本文がある場合だけ、先頭の PCM を送る 20 ms 枠のトラック書き込み直前に一度だけ送る。

```json
{
    "type": "segment",
    "speech_id": 7,
    "timestamp": 0.04,
    "message": "こんにちは。"
}
```

`timestamp` は同一発話で先行する要求の累積 PCM サンプル数を 48000 で割った秒数。上例では先行する 1920 サンプル分の通知が欠落しても、この区間だけで表示できる。発話番号と時刻の組が同じ区間や、それ以前の遅着分は追加しない。取消後は対象発話を無視し、接続を置き換えたときは旧接続の通知を破棄して時刻をリセットする。既に表示した本文は通常の履歴上限に従う。区間通知から口形や期限は作らない。

モーラ列がある場合は次のスキーマを使う。

```json
{
    "speech_id": 1,
    "timestamp": 0.02,
    "message": "こんにちは",
    "vowel": "o",
    "text": "ん",
    "length": 0.08,
    "new_text": true
}
```

- 各20 ms音声フレームの開始サンプルを含む有効モーラがある場合だけ、そのフレームのトラック書き込み直前に1件生成する。
- `timestamp`は発話開始からのフレーム開始サンプルを48000で割った秒、`length`はモーラのサンプル幅を48000で割った秒とする。
- `message`は復号前の同じ合成結果に含まれる元メッセージを保持する。
- 生成側上の`vowel` / `text`が`nil`の場合は空文字列へ変換し、非`nil`の空文字列も空のまま送る。
- `new_text`は同じモーラを送る最初のフレームだけ`true`、後続フレームは`false`とする。
- フロントの口形期限は後続フレームの音声位置でも更新する。再バッファで期限が切れた同じモーラは残り時間だけ復帰し、文字とモーラIDを追加しない。期限後も識別用に最後の1件を保持する。
- モーラ境界がフレーム内にある場合は次フレームの開始から新しいモーラへ切り替える。有効モーラがないフレームは音声だけを送る。
- 処理工程世代変更時は、旧世代の未送信音声、`text_ch`、`telop_ch`イベントを一括破棄する。

#### 発話取消通知（`text_ch` の `speech_cancelled`）

**破壊的変更**: 通常会話モード（`chat` / `sincro`）の `text_ch` へ、Barge-in 等の発話単位キャンセルに伴う口形・テロップ即時停止のための制御メッセージを追加する。従来の `ChatMessage`（`type` キーなし）と `"type": "speech_cancelled"` で厳格に区別する。フロントエンドと `sincro-rtc` を同時更新する。

```json
{
    "type": "speech_cancelled",
    "speech_id": 1,
    "reason": "barge_in"
}
```

| フィールド  | 型     | 制約と意味                                                  |
| ----------- | ------ | ----------------------------------------------------------- |
| `type`      | 文字列 | 固定値 `"speech_cancelled"`                                 |
| `speech_id` | 整数   | 中断された応答の発話識別子（0以上の整数）                   |
| `reason`    | 文字列 | 固定語彙: `"barge_in"` / `"superseded"` / `"client_cancel"` |

- `sincro-rtc` は対象発話の未再生PCM・未送信テロップ・未確定応答テキストを破棄した直後に `text_ch` へ送信する。
- フロントエンドは `speech_cancelled` を受信したら、対象 `speech_id` の現在モーラと AI 発話保持期限（`aiSpeechHoldMs`）を即時終了して閉口へ遷移させ、同セッション内で後着する対象 `speech_id` の `telop_ch` および `system` 応答更新を破棄する（既表示のチャット履歴および別 `speech_id` は維持する）。

### 接続設定の応答

```json
{
    "authMode": "disabled",
    "offerURL": "/api/v1/RTCSignalingServer/offer",
    "candidateURL": "/api/v1/RTCSignalingServer/candidate",
    "iceServers": [],
    "lipSyncSource": "mora",
    "conversationModes": ["chat", "sincro"]
}
```

**破壊的変更**として通常会話の口形同期方式 `lipSyncSource` を追加する。VOICEVOX は `mora`（旧応答で省略した場合も同じ）、Irodori と chibi-tts は `audio` を返す。翻訳は常に受信音声を使い、診断には適用しない。利用者の開始操作で音声解析を準備し、新規接続時に設定を確定する。置換接続で方式が変わる場合は再開始を案内する。解析できない場合は音声要素で再生する。取消は表示を解除し、受信済み音声の再生は止めない。

`authMode` は認証動作モード（`"disabled"` または `"passkey"`）を返す必須フィールドである。`conversationModes`はこの配置で受理する通常の会話モードを返す。`current` と `cpu-all` は上例の両方、`cpu-chat` は `["chat"]`、`cpu-sincro` は `["sincro"]` を返す。**破壊的変更**として、`chat` が含まれない配置も受け付ける。[配置の選択](../../migration/multimodal-asr/README.md#配置とモード選択)を参照する。リアルタイム音声翻訳が有効かつ提供可能な配置では、ここに `"translate"` を追加して返す（例: `["chat", "sincro", "translate"]` または `["chat", "translate"]`）。診断用の `echo` と `playback` はこの一覧に含めない。

`authMode`・`conversationModes` および `"translate"` の追加は破壊的変更であり、Goとフロントを同時に更新する。設定応答は `Cache-Control: no-store` とし、新しい接続では配置を再確認する。保存したモードが利用できなければ、その理由を表示して利用者の選び直しを待つ。

### Offer要求

```json
{
    "sdp": "...",
    "type": "offer",
    "talk_mode": "chat",
    "offer_request_id": "8e0e18a9-243b-4c72-8e97-a1b103854e42",
    "offer_revision": 1,
    "previous_session_id": "01K1AF2Y0H0000000000000000"
}
```

`talk_mode`への`playback`および`translate`の追加は公開通信契約の破壊的変更であり、対応するフロントとRTCサーバーを同時に更新する。

初回Offerでは`session_id`を送らず、`talk_mode`は`chat`、`sincro`、`translate`、診断用の`echo`、または既定素材を再生する`playback`、
`offer_request_id`はフロントエンド発行UUID、`offer_revision`は`1`を必須とする。
ただしPionは互換性のため、`session_id`、`offer_request_id`、`offer_revision`をすべて省略した
旧形式の初回Offerだけを受理し、サーバー側でUUIDと改訂番号 `1`を生成する。旧形式は要求IDを
持たないため、HTTP再試行で同じAnswerを返す保証はない。識別情報の一部だけの省略、空値、形式不正はHTTP 400とする。
`previous_session_id`は任意のULIDで、旧セッションとの相関ログだけに使う。
`session_id`の省略と`null`/空文字は同一視せず、初回Offerに後者があればHTTP 400とする。
`previous_session_id`も省略または厳格な形式のULID文字列だけを許可し、`null`や文字列以外はHTTP 400とする。

配置で提供していない会話モードの初回Offerは、セッション作成・下流接続前にHTTP 422で拒否し、JSONの `error` に理由と選択できるモードを返す。この判定は診断用モードや既存セッションの更新には適用しない。更新時はセッション作成時のモードとの一致を検査する。

`playback`は下流サービスへ接続せず、起動ディレクトリの`assets/playback/default/`にある検証済み素材を
セッション単位で繰り返す。素材の欠落・破損・時刻不整合は初回OfferをHTTP 422で拒否し、既存セッションや
`chat`、`sincro`、`echo`へ波及させない。素材のPCMとモーラはプロセス内で共有するが、再生位置、`speech_id`、
送信待機は各セッションが所有する。`text_ch`は開始時に本文を1回だけ送り、周回ごとの同期は`telop_ch`だけで扱う。
周回の`speech_id`はセッション内で単調増加し、時刻は0へ戻る。フロントは遅れて届いた旧周回と過去時刻を破棄する。
同じ要求IDを再試行するときは同じSDPバイト列を送り、SDPを再生成した場合は新しいUUIDを発行する。

更新Offerでは初回と同じ`offer_request_id`、既存の厳格な形式のULID `session_id`、
現在値より1大きい`offer_revision`、セッション作成時と同じ`talk_mode`を必須とする。
`previous_session_id`と`translate`は更新では送らない。`translate`セッションの更新Offer（ICE再起動）では初回に確定した翻訳方向と声色設定を維持し、声色見本を再送しない。

### リアルタイム音声翻訳（`translate`）の拡張契約

**破壊的変更**: `conversationModes` への `"translate"` 追加、初回 Offer の `translate` オブジェクト、`text_ch` 上の翻訳専用 JSON メッセージは公開通信契約の破壊的変更であり、フロントエンドと `sincro-rtc` を同時に更新する。

#### 提供判定と初回 Offer の `translate` オブジェクト

- 提供可否は `sincro-rtc` の `--translate-mode` / `SINCRO_TRANSLATE_MODE`（`off` / `auto` / `on`、優先順位の詳細は [SpeechTranslatorサービス設計](../backend/services/speech-translator.md#設定と配備) を参照）で決める。無効または提供不能な配置では `config.json` の `conversationModes` に `"translate"` を含めず、初回 Offer の `talk_mode: "translate"` はセッション作成前に HTTP `422` で拒否する。
- 初回 Offer では `talk_mode: "translate"` のときに限り任意オブジェクト `translate` を指定できる。他モードへの付与、更新 Offer への付与、`translate` への `null` やオブジェクト以外の値、および未知キーは HTTP `400` とする。`translate` 自体を省略した場合は `direction: "ja2en"`、`voice_preset: "self"`（見本なし）として正規化する。

```json
{
    "sdp": "...",
    "type": "offer",
    "talk_mode": "translate",
    "offer_request_id": "8e0e18a9-243b-4c72-8e97-a1b103854e42",
    "offer_revision": 1,
    "translate": {
        "direction": "ja2en",
        "voice_preset": "female",
        "voice_sample": "<Base64 PCM>"
    }
}
```

| フィールド     | 型     | 制約と意味                                                                                                                              |
| -------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `direction`    | 文字列 | `translate` 指定時は必須。初期対応は `ja2en`、`en2ja`、`ja2ja`、`en2en`。`null`・空文字・未知値は HTTP `400`                            |
| `voice_preset` | 文字列 | 任意。`self`、`female`、`male`、`custom` のいずれか。`null`・空文字・未知値は HTTP `400`                                                |
| `voice_sample` | 文字列 | 任意。空白を含まない標準 Base64 符号化の 16 kHz モノラル 16 bit s16le 生 PCM。復号後 32,000〜320,000 バイト（1〜10 秒）かつ偶数バイト長 |

- 声色指定の正規化と整合規則（Go と TypeScript で統一する）:
    - `voice_preset` 省略かつ `voice_sample` 省略は `voice_preset: "self"`（見本なし）へ正規化する。
    - `voice_preset` 省略かつ有効な `voice_sample` 指定は `voice_preset: "custom"` へ正規化する。
    - `voice_preset: "self"` と `voice_sample` の同時指定は HTTP `400` とする。
    - `voice_preset` が `"female"` / `"male"` / `"custom"` のときは有効な `voice_sample` を必須とし、欠落・`null`・空文字・Base64 不正・長さ範囲外・奇数バイトは HTTP `400` とする。同梱プリセット音声はフロントエンド側で PCM 化して `voice_sample` に載せる。
- HTTP 本文全体は既存の 1 MiB 上限内に収める（最大 320,000 バイトの Base64 は 426,668 バイト ≒ 約 417 KiB）。1 MiB 超過は HTTP `413` とする。
- `sincro-rtc` は訳文テキスト、入出力音声、`voice_sample` の内容、ファイル名、SDP をログに記録しない。

#### `translate` モードの DataChannel 送受信（`text_ch`）

- `translate` でも既存の DataChannel 確立手順に従い `text_ch` と `telop_ch` を作成する。`sincro-rtc` は `text_ch` 確立後に下流 `SpeechTranslator` へ接続し、初期状態の `ready` / `error` を取りこぼさず配送する。モーラ列は存在しないため `telop_ch` は使用せず、翻訳後テロップと状態通知は信頼性・順序保証のある `text_ch`（UTF-8 JSON、64 KiB 以下）で送受信する。
- 翻訳メッセージは識別キー `"type"` を持ち、既存の `ChatMessage` 形式と明確に区別する。

| 方向            | `type`             | JSON 形式と意味                                                                                       |
| --------------- | ------------------ | ----------------------------------------------------------------------------------------------------- |
| サーバー → 端末 | `translate_text`   | `{"type":"translate_text","sequence":1,"text":"Hello"}`。音声送出位置に同期した訳文増分（空白保持）   |
| サーバー → 端末 | `translate_status` | `{"type":"translate_status","status":"ready"}`。下流 `SpeechTranslator` の準備完了                    |
| サーバー → 端末 | `translate_status` | `{"type":"translate_status","status":"late","late":true}`。遅延警告の発生（`true`）と回復（`false`）  |
| サーバー → 端末 | `translate_status` | `{"type":"translate_status","status":"done"}`。話し終え後の残音声・残訳文送出完了                     |
| サーバー → 端末 | `translate_status` | `{"type":"translate_status","status":"error","code":"translator_busy"}`。固定コードによる異常終了通知 |
| 端末 → サーバー | `translate_finish` | `{"type":"translate_finish"}`。話し終え通知（冪等）。残余フラッシュ後にサーバーから `done` を返す     |

- `translate_text.sequence` は `sincro-rtc` がセッション単位で `1` から `+1` ずつ連続採番する（内部 `SpeechTranslatorEvent.sequence` とは独立する）。
- 同期基準と再生終了条件:
    - 訳文と訳音声の順序同期は `sincro-rtc` の 20 ms RTP 送出時計を基準とし、先行する音声フレームを RTP トラックへ書き出した時点で後続の `translate_text` を送出する（内部キューおよび 20 ms 未満端数の扱いは [音声翻訳のWebSocket契約](speech-translator-websocket.md#音声サンプルレート変換と訳文同期規則) を参照）。
    - ブラウザー実再生にはネットワーク遅延・ジッターバッファ・口形同期用の約 60 ms スピーカー遅延が加わるため、フロントエンドは `translate_text` 受信時にそのまま描画し、`done` 受信後は末尾音声の途切れを防ぐため短い再生排出待ち（200 ms 目安）または利用者の明示終了をもって接続を閉じる。
- `code` の固定エラーコード一覧は [音声翻訳のWebSocket契約](speech-translator-websocket.md#固定エラーコード) を正本とし、例外原文や訳文を含めない。
- `translate` モードの口形同期は、フロントエンドが受信した WebRTC 返却音声トラックからリアルタイムに推定する。

```json
{
    "sdp": "...",
    "type": "offer",
    "talk_mode": "chat",
    "session_id": "01K1AF2Y0H0000000000000001",
    "offer_request_id": "8e0e18a9-243b-4c72-8e97-a1b103854e42",
    "offer_revision": 2
}
```

### Offer応答

```json
{
    "sdp": "...",
    "type": "answer",
    "session_id": "01K1AF2Y0H0000000000000001",
    "offer_revision": 1
}
```

同じ要求IDと同じ条件の直列・並行再試行は、候補収集済みの同じAnswerとセッションIDを返す。
要求IDは受信したSDPバイト列のSHA-256へ結び付け（`translate` の初回Offerではさらに `talk_mode` と正規化済み `translate` 設定［`direction`・`voice_preset`・復号後 `voice_sample` のSHA-256］も指紋に含める）、異なるSDPや異なる翻訳設定への再利用をHTTP 409で拒否する。
完了済みAnswerと終了セッションの終了を示す記録は2分保持し、両者と処理中のものを合計1000件まで保持する。
期限内項目を容量の都合で削除しない。有効セッションは作成予約を含めプロセス当たり100件までとする。

更新Offerはセッション単位で同時に1つだけの実行とし、Offer適用、Answer生成、候補追加を直列化する。
同じ改訂番号と同じSDPの完了後再試行には保存済みAnswerを返す。同じ改訂番号の異なるSDP、
旧改訂番号、現在値から2以上進んだ改訂番号、初回と異なる要求ID、並行更新はHTTP 409とする。
成功時は既存`session_id`、`RTCPeerConnection`、DataChannel、処理工程と同じ改訂番号のAnswerを返す。
保存済み`talk_mode`と異なる有効値もHTTP 409とし、処理工程のモードは変更しない。`playback`も同じモードを維持し、下流へ接続しない。`echo`は入力を
返却音声トラックへ折り返すだけで、`text_ch`と`telop_ch`へ認識文・モーラを送らず、下流サービスへ接続しない。

相手側の接続情報適用前の更新失敗は現在の改訂番号を維持して再試行可能とする。
適用後にAnswer生成または候補収集が失敗した場合はPion切り戻しへ依存せずセッションを終了し、
未完成Answerをキャッシュしない。

### ICE候補の要求

```json
{
    "session_id": "...",
    "offer_revision": 2,
    "candidate": {
        "candidate": "...",
        "sdpMid": "0",
        "sdpMLineIndex": 0,
        "usernameFragment": "..."
    }
}
```

`session_id`と`offer_revision`は必須で、現在受理済みの改訂番号だけを受理する。
候補収集の完了通知は明示的な`candidate: null`で送る。`candidate`フィールドの省略はHTTP 400であり、
`null`とは同一視しない。

候補の冪等キーは候補文字列の受信バイト列、`sdpMid`、`sdpMLineIndex`、
`usernameFragment`のタプルである。任意フィールドの省略と`null`は同一視するが、
文字列の前後の空白除去や大文字・小文字の変換は行わない。候補収集の完了通知も1件として重複排除する。
1改訂番号当たり異なる候補は64件までとし、重複候補は上限へ加算せずPionへ再適用しない。

### ICE候補の応答

```json
{
    "status": true
}
```

受理または重複済み候補には`status: true`を返す。不明セッション、終了セッション、改訂番号競合は
それぞれHTTP 404、410、409とし、別セッションへ代替処理しない。

## エラーの扱い

- JSONの構文・型、フィールドの有無、UUID/ULID/revisionの形式、SDP/candidate不正、および未知フィールド（ブラウザー自己申告の `user_id`・`role`・`speaker_id` 等を含む）はHTTP 400を返す。
- `SINCRO_AUTH_MODE=passkey` 時は `/offer`・`/candidate` に有効な `sincro_session` Cookie と CSRF 検証（`Origin` 完全一致・`Sec-Fetch-Site: same-origin`・`Content-Type: application/json`）を必須とし、未認証は HTTP 401、権限外モード（非 `admin` の `echo` / `playback`）や他ユーザー所有 `session_id` への更新 Offer・ICE 候補送信は HTTP 403 で拒否する。初回 Offer 受理時に検証済みセッションから確定した `(user_id, display_name, role)` を RTC セッションへ固定し、`disabled` 時は `local-default` / `""` / `member` を割り当てる。`POST .../diagnostics` は認証不要のまま維持する。
- 不明セッションはHTTP 404、終了セッションと有効な初回Offer終了を示す記録はHTTP 410を返す。
- 要求ID/SDP/revision/`talk_mode`の競合と並行更新はHTTP 409を返す。
- HTTP本文の1 MiB超過、SDPの256 KiB超過、候補文字列の8 KiB超過はHTTP 413を返す。
- セッション上限、初回Offer登録簿上限、1改訂番号の候補64件超過はHTTP 429を返す。
- 候補収集が起動時設定の期限を超えた場合はHTTP 504を返し、失敗結果をキャッシュしない。
- 不正DataChannelまたは想定外トラックはRTCセッションの終了対象とする。
- 候補の形式異常はHTTP 400で拒否する。フロント側の終了・再接続条件は以下に従う。
- `expression_code`の未知値や欠落はフロント側で中立として扱う。

フロントエンドは400、401、403、409、413、応答解析・識別情報不一致、再試行回数の使い切りを当該PeerConnection
世代の回復不能な失敗として扱う。401・403は自動再試行せず認証・認可失敗として分類・通知し、候補キューを破棄してPeerConnectionを終了する。
AppControllerの明示的な再開始またはページ再読み込みまで新セッションを自動作成しない。候補送信失敗も
単体破棄せず、同じ世代を失敗させる。

更新Offerまたは候補の404/410だけはサーバーセッション消失として扱う。既知の旧`session_id`を
`previous_session_id`に設定し、新しいPeerConnection、DataChannel、要求IDによる初回Offerへ
置き換える。送信用音声トラックは停止せず新PeerConnectionへ引き継ぐ。初回Offerの410は
応答から旧セッションを復元できないため回復不能な失敗とする。
409はrevision/requestの識別情報の競合を示すため、条件を確認せずに再試行しない。

## 時間切れ・再試行

- フロントエンドからPionへはTrickle ICEを使う。Pionからの候補はAnswer SDPへ収集して返すhalf-trickleとする。
- 識別情報付き初回OfferのHTTP応答を失った場合は、同じ要求IDと同じSDPで再送する。旧形式の初回Offerは同一Answer再試行を保証しない。
- 更新OfferのHTTP応答を失った場合は、同じセッションID、要求ID、改訂番号、SDPで再送する。
- フロントエンドは更新Answerを受け取るまで同改訂番号の候補をキューし、成功後に順序を保って送る。
- 候補キューはPeerConnection世代ごとに最大64件のFIFOとする。容量超過、Offer失敗、
  候補送信失敗ではキューを全破棄し、世代を回復不能な失敗またはセッション消失時の
  接続資源一式の置き換えへ遷移させる。
- `disconnected`から10秒以内に自然復旧した場合はセッションを維持し、更新を要求しない。
- `failed`は即時、`disconnected`の10秒猶予時間超過は1回だけICE再接続を開始する。Offer生成・送信・
  候補書き出しはPeerConnection単位の同時に1つだけの実行とし、連続イベントで並行Offerを作らない。
- ICE再接続成功後は同じPeerConnection、DataChannel、処理工程世代で音声を再開する。
- Offer HTTPは1実行10秒、候補HTTPは1実行5秒の中断時間切れを持つ。HTTP実行は最大4回
  （初回1回と再試行3回）、全体期限は30秒とする。429、5xx、ネットワークエラーだけを再試行し、
  失敗した実行1/2/3の後は500ms、1秒、2秒を上限とする全待機範囲でのランダムな揺らぎ `[0, cap]`で待つ。
  `Retry-After`があれば揺らぎより優先する。
- 各HTTP実行の時間切れは操作固有時間切れと全体期限残時間の小さい方へ範囲制限する。
  残時間が0以下、または待機時間が残時間以上なら次のHTTP実行を開始しない。同じHTTP再試行では
  直列化済み本文、SDP、要求ID、改訂番号を変更しない。
- 改訂番号なし初回Answerは配信済みフロントエンドとの互換のため受理する。旧形式モードの切断では
  更新Offerを送らず、新しいPeerConnection/DataChannelで改訂番号なし初回接続を作り直す。

## バージョン管理

- 現時点では明示的な通信規約バージョンフィールドは持たない。
- 互換性に影響する変更はフロントエンド / バックエンド同時更新とし、`documents/design/index.md`の導線も更新する。

## 検証項目

| 観点        | 確認内容                                                   |
| ----------- | ---------------------------------------------------------- |
| 設定        | `config.json`が接続先、ICE設定、利用できる会話モードを返す |
| offer       | 初期・更新Answer、改訂番号retry/競合を処理できる           |
| 候補        | 改訂番号付き候補、null、重複排除、64件上限を処理できる     |
| DataChannel | 両チャネルが開き、各チャネルの信頼性属性どおり受信する     |
| 再接続      | 猶予期間・期限内の同一PeerConnection再接続を確認する       |

## 参照

- `documents/design/backend/services/sincro-rtc.md`
- `documents/design/frontend/app-shell.md`
- `documents/design/archive/legacy-flat/networking_rtc.md`
- [Passkey認証とユーザー・ロール管理の統合設計](../architecture/passkey-auth-and-roles.md)（`config.json`・`/offer`・`/candidate` の認証・認可拡張とセッション所有者検証）

## ブラウザー診断の受付

追加APIは`POST /api/v1/RTCSignalingServer/diagnostics`。既存CaddyのRTC wildcardとConsul探索を使い、追加公開ポートや管理者トークンを必要としない。
会話開始前も受け付け、既存のOffer/Candidate形式は変えない。
`Origin`のscheme・hostと受信先を照合し、`Sec-Fetch-Site`があれば`same-origin`だけを許可する。Caddyの`X-Forwarded-Proto`でHTTPS終端を識別する。
CORSは追加しない。端末の申告は認証・所有権の証明ではなく、相関用の情報として扱う。

`Content-Type: application/json`で次を送る。未知の項目・自由文は拒否する。

```json
{
    "client_id": "ab36ef90-fcf8-44b9-9b15-a1e198ca50fd",
    "dropped": 0,
    "failures": 0,
    "events": [
        {
            "event": "microphone",
            "reason": "permission_denied",
            "client_time": "2026-09-22T00:00:00.000Z",
            "count": 1
        }
    ]
}
```

| 項目                  | 制約と意味                                                                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `client_id`           | タブの起動ごとに発行するUUID。恒久的な端末追跡には使わない                                                                                                                                                                                                         |
| `dropped`, `failures` | 端末内の累積破棄数と転送失敗数。必須整数、0〜1000000で飽和                                                                                                                                                                                                         |
| `events`              | 1〜8件。本文全体16KiBまで                                                                                                                                                                                                                                          |
| `event`               | `microphone`, `camera`, `rtc`, `rtc_telop`, `rtc_text`, `rtc_track`, `signaling`, `model`, `render`, `webgl`, `unhandled_error`, `unhandled_rejection`, `vad_worker`, `tracker_worker`                                                                             |
| `reason`              | `unknown`, `permission_denied`, `not_found`, `not_readable`, `overconstrained`, `security`, `aborted`, `failed`, `ready`, `ended`, `connected`, `completed`, `disconnected`, `closed`, `lost`, `restored`, `idle`, `loading`, `running`, `fallback`, `unavailable` |
| `client_time`         | 端末の発生時刻。RFC 3339、35文字以内、2000〜2100年。時刻精度は端末に依存する                                                                                                                                                                                       |
| `operation`           | `signaling`だけで使える任意項目。`initial-offer` / `update-offer` / `candidate`。空・null・未知値は拒否                                                                                                                                                            |
| `http_status`         | `signaling`だけで使える任意の整数100〜599。未取得は省略し、null・小数・文字列は拒否                                                                                                                                                                                |
| `ice_summary`         | `rtc`だけで使える任意オブジェクト。下記8項目だけを許可し、null・未知キーは拒否                                                                                                                                                                                     |
| `count`               | 同じ診断の連続回数。必須整数、1〜1000000                                                                                                                                                                                                                           |
| `session_id`          | 検証済みAnswerのULID。任意で、省略・空・nullは会話IDなし。受信側で会話の所有者とは扱わない                                                                                                                                                                         |

**破壊的変更**: 診断eventsに`operation`と`http_status`を追加する。新Goは項目のない既存形式も受理するが、新フロントの追加項目は旧Goの未知項目拒否に抵触するため同時更新が必要である。Offer/Candidate本体の通信形式は変えない。

HTTP実行で失敗を得た時点で一度記録する。復旧する更新Offer・Candidateの404/410、再試行中の429/503、HTTP状態のない通信失敗も対象とする。集約キーへ操作とHTTP状態を含め、終端ログ・再試行警告では同じHTTP失敗を再記録しない。

`ice_summary`は既存の失敗時getStats収集にだけ付ける。省略項目は取得不能を表し、選択ペアがない場合の値を推測で補わない。開始時の会話IDを保持し、非同期取得中に接続が変わっても、新しい会話IDを付けない。開始時にIDがなければ省略する。

| 要約項目                             | 許可する値                                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `signaling_state`                    | `stable` / `closed` / `have-local-offer` / `have-local-pranswer` / `have-remote-offer` / `have-remote-pranswer` |
| `gathering_state`                    | `new` / `gathering` / `complete`                                                                                |
| `pair_state`                         | `frozen` / `waiting` / `in-progress` / `failed` / `succeeded`                                                   |
| `local_type`, `remote_type`          | `host` / `srflx` / `prflx` / `relay`                                                                            |
| `pair_count`, `succeeded_pair_count` | 0〜1000000の整数                                                                                                |
| `rtt_ms`                             | ミリ秒。0以上の有限数                                                                                           |

**破壊的変更**: 任意の`ice_summary`も新フロントとGoの同時更新が必要である。新Goは要約のない既存形式を受理するが、旧Goは新項目を拒否する。要約の内容が異なる診断は集約しない。IP・ポート・候補ID・SDP・userAgent・getStatsの任意属性は送信しない。

成功は空の204。メソッド違い405、別オリジン403、形式違い415、不正項目・件数400、サイズ超過413、頻度超過429を返す。
受付はRTCプロセス全体で1分60要求まで。429は`Retry-After: 60`を返す。診断だけの制限で、会話APIの受付量とは分離する。

RTCは`source=browser`、`event=browser_diagnostic`と固定メッセージを出し、端末の種別を`diagnostic_event`へ格納する。
`client_time`と`received_at`を分け、通常の`timestamp`・`host`・`service`等はサーバーと収集側が決める。
本文、URL、stack、device label、SDP、ICE candidate、認証情報、任意context、音声・映像・推論結果は送信・保存しない。
診断に本文項目がないため、内容ログの無効化をクライアント値で解除できない。
