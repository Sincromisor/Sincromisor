# 音声パイプラインのWebSocket契約

## 要約

- Goパイプライン調停器とSpeechExtractor / SpeechRecognizer / TextProcessor / VoiceSynthesizer間のWebSocket契約を定義する。
- 4系統のWebSocketはmsgpackバイナリを使い、調停器がキューで中継する。
- モデルの互換性を失う変更は、`sincro-models`と各送信処理 / receiver / 処理担当を同時に更新する。

## 生成側・利用側

- 生成側
    - Goパイプライン調停器: 音声フレーム、認識結果、応答テキスト
    - 下流サービス: 抽出 / 認識 / テキスト / 音声合成結果
- 利用側
    - SpeechExtractor、SpeechRecognizer、TextProcessor、VoiceSynthesizer、Goパイプライン調停器

## 互換性方針

- WebSocketパス、msgpackモデル、必須フィールドの変更は破壊的変更として扱う。
- `sincro-models`の変更は各サービスとGoパイプライン調停器を同時に確認する。
- TextProcessorのチャット / テロップ契約変更はフロントエンドRTC契約にも影響する。

## エンドポイント・チャネル

| サービス         | エンドポイント                                       | 用途                                              |
| ---------------- | ---------------------------------------------------- | ------------------------------------------------- |
| SpeechExtractor  | `/api/v1/SpeechExtractor/extract?max_silence_ms=...` | 音声フレームから音声区間を抽出                    |
| SpeechRecognizer | `/api/v1/SpeechRecognizer/recognize`                 | 音声区間をテキストへ変換                          |
| TextProcessor    | `/api/v1/TextProcessor/{talk_mode}`                  | 認識テキストから応答テキスト / テロップ情報を生成 |
| VoiceSynthesizer | `/api/v1/VoiceSynthesizer/synthesize`                | 応答テキストを音声化                              |

## 送受信データ

- モデル送受信データはMessagePackバイナリフレームとする。
- SpeechExtractorの初期化後に送る未加工PCMだけはモデルを持たないバイナリフレームとする。
- TextProcessorの応答バイト列はGoで振り分け用のフィールドを復号した後も再符号化せず、
  同じバイト列をVoiceSynthesizerへ渡す。

### 発話終端の判断

SpeechExtractorはSilero VADで発話・休止を検出し、Smart Turnで終端を判断する。
発話開始は[音声区間抽出設計](../backend/services/speech-extractor.md#発話検出と終端判断)の開始条件に従う。不成立の開始候補は抽出結果を送らず、発話IDや通番を消費しない。
`max_silence_ms`は従来の無音だけによる確定時間から、モデル判定を始める非発話時間と
推論失敗時の代替確定の基準へ変わる。Goが渡す既定値はchatが800ms・sincroが600msとし、
`sincro-rtc` の設定（`SINCRO_EXTRACTOR_CHAT_MAX_SILENCE_MS` / `SINCRO_EXTRACTOR_SINCRO_MAX_SILENCE_MS`、安全範囲 `1..3000`）で調整できる。
未完了判定では同じ発話を継続し、連続非発話3,000msで確定する。通常の確定は従来より
遅れる場合がある。非発話時間は入力サンプル数で測り、32msの判定境界へ切り上げる。

MessagePackのスキーマ、差分PCM、通番、確定後に発話IDを進める契約は維持する。
`start_at`は成立した発話候補の最初の開始検出時刻を保持する。

### 通信方向

| 方向                                  | モデル                                | 用途                                                      |
| ------------------------------------- | ------------------------------------- | --------------------------------------------------------- |
| Go → SpeechExtractor                  | `SpeechExtractorInitializeRequest`    | セッションと入力PCM形式の初期化                           |
| Go → SpeechExtractor                  | モデルなしの未加工PCMバイナリフレーム | 連続音声入力                                              |
| SpeechExtractor → Go                  | `SpeechExtractorResult`               | 発話区間のPCMと確定状態                                   |
| Go → SpeechRecognizer                 | `SpeechExtractorResult`               | 認識対象の発話区間                                        |
| SpeechRecognizer → Go                 | `SpeechRecognizerResult`              | text/scoreタプルの列                                      |
| Go → TextProcessor                    | `TextProcessorRequest`                | 認識文とチャット履歴                                      |
| TextProcessor → Go → VoiceSynthesizer | `TextProcessorResult`                 | 振り分けフィールドを復号し、元バイト列を変更せずTTSへ転送 |
| VoiceSynthesizer → Go                 | `VoiceSynthesizerChunk`               | 48kHzモノラル PCMの区間、要求識別、モーラ、完了           |

`SpeechRecognizerResult`、`TextProcessorResult`、`VoiceSynthesizerChunk`はGo利用側専用である。
Goは音声認識処理結果から別モデルの `TextProcessorRequest`を生成するため、
`SpeechRecognizerResult`を再符号化しない。`TextProcessorResult`と
`VoiceSynthesizerChunk`にもGo本番符号化APIを設けない。

### フィールドのスキーマ

表の `required, nullable`はキー自体が必須で、値にMessagePack `nil`を許すことを表す。
その他の必須フィールドは `nil`を許さない。文字列の空、リストの空、
バイナリの空はコーデック層で許可し、業務領域上の範囲や形式の妥当性は各クライアントが検証する。

| モデル                             | フィールド                                                                                                                                                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SpeechExtractorInitializeRequest` | `session_id: string`、`start_at: float`、`voice_sampling_rate: int64`、`voice_sample_bytes: int64`、`voice_channels: int64`、`start_speech_id: int64 (optional)`、`sequence_offset: int64 (optional)`                                                                                |
| `SpeechExtractorResult`            | `session_id: string`、`speech_id: int64`、`sequence_id: int64`、`start_at: float`、`confirmed: bool`、`voice: binary`、`voice_dtype: string`、`voice_sampling_rate: int64`、`voice_sample_bytes: int64`、`voice_channels: int64`                                                     |
| `SpeechRecognizerResult`           | `session_id: string`、`speech_id: int64`、`sequence_id: int64`、`start_at: float`、`confirmed: bool`、`result: list<[string, float \| nil]>`                                                                                                                                         |
| `ChatMessage`                      | `speech_id: int64`、`message_id: string`、`message_type: string`、`speaker_id: string`、`speaker_name: string`、`expression_code: int64 \| nil`、`message: string`、`created_at: float`                                                                                              |
| `ChatHistory`                      | `messages: list<ChatMessage>`                                                                                                                                                                                                                                                        |
| `TextProcessorRequest`             | `attempt_id: int64`、`session_id: string`、`sequence_id: int64`、`confirmed: bool`、`speaker_role: string`（固定語彙 `"admin"` / `"member"` / `"guest"`）、`history: ChatHistory`、`request_message: ChatMessage`                                                                    |
| `TextProcessorResult`              | `attempt_id: int64`、`session_id: string`、`sequence_id: int64`、`confirmed: bool`、`history: ChatHistory`、`request_message: ChatMessage`、`response_message: ChatMessage`、`end_of_response: bool`、`voice_text: string \| nil`                                                    |
| `VoiceSynthesizerChunk`            | `attempt_id: int64`、`cancelled: bool`、`request_id: int64`、`speech_id: int64`、`sequence: int64`、`sample_offset: int64`、`final: bool`、`pcm: binary`、`message: string`、`mora_queue: list<Mora>`。`Mora`は `vowel: string \| nil`、`length: float`、`text: string \| nil`を持つ |

すべてのPython整数はGoの符号付き `int64`範囲で受理する。負の値は通信上の
表現として許可するが、`int64`を超える符号なし整数は拒否する。
`voice`はMessagePack文字列へ暗黙変換せずバイナリだけを受理する。

### 認識スコアの欠測

`result` の各要素は長さ2の配列を維持し、スコアだけに `nil` を許す。これは数値のみを受理する旧Go利用側への破壊的変更であり、認識サービス・Go復号・保存モデルを同時に更新する。[認識サービス](../backend/services/speech-recognizer.md)が返すMessagePackのスコアはモデルごとに異なる。

- GPUのParakeetは、内部の数値スコアを辞書候補の採否判断だけに使う。応答では暫定・確定とも、空文や辞書補正後も含めて `nil` を返す。
- CPU認識器は `nil` を返す。空の暫定仮説も `["", nil]` として一応答を返す。

保存JSONではMessagePackの `nil` を `null` とし、数値の0は0のまま保存する。Goは欠測と数値0を区別し、整数・文字列・不正な組の長さ・`nil` のリストは引き続き拒否する。本文抽出とTextProcessorへ渡す文字列はスコアに依存しない。辞書補正で一つでも欠測を含む本文をまとめた場合は補正後も欠測とし、ローカル/S3の `recognizedResult` もJSON `null` を保存する。

### 合成音声の区間転送

`/api/v1/VoiceSynthesizer/synthesize`の返却は、完全な `VoiceSynthesizerResult`から
`VoiceSynthesizerChunk`の列へ変更した。これはMessagePackの破壊的変更であり、PythonとGoを同時に更新する。
エンドポイントと要求である `TextProcessorResult`は維持する。完成音声のキャッシュモデルは引き続き
`VoiceSynthesizerResult`であり、ネットワーク上の区間とは分ける。

- `request_id`は接続ごとに1から始まる合成要求の連番。`voice_text`がある入力だけを数える。
  同じ `speech_id`に複数のテキスト増分がある場合も別要求となる。会話全体の終了を表す `end_of_response`とは独立する。
- `sequence`は要求ごとに0から始まり、データ区間と完了区間を通して1ずつ増える。
  `sample_offset`はその要求の先頭から数えたPCMサンプル位置で、前区間の末尾と一致しなければならない。
- `pcm`は48kHz・モノラル・符号付き16ビットのリトルエンディアンの生PCM。WAVヘッダーやOpusファイルを含めない。
  データ区間は非空の偶数バイトで、最大24,000サンプル（0.5秒）とする。要求全体は最大120秒とする。
- `sequence=0`の先頭データ区間だけが `message`と要求全体の `mora_queue`を持ち、後続区間では空文字列と空リストにする。
  先頭の `mora_queue=[]` はモーラなしを表す。この場合、本文があれば最初の PCM 送出時に [区間通知](frontend-rtc.md) を生成する。後続の空配列で通知を繰り返さない。
  モーラ位置は要求内のPCMサンプル位置から計算し、20msごとの出力位置で参照する。
- `final=true`はPCMが空の終端区間で、`sample_offset`は総サンプル数を表す。
  正常終端（`cancelled=false`）はWAV全体の受信・検証後にだけ送る。空音声、終端欠落、区間の逆行・重複・欠損、不正なメタデータを正常完了にしない。
- Goの送信側は未完了8要求までとし、上限時は正常または取消終端による枠の解放を待つ。呼出元の取消・接続終了で待機を解除し、予約前の取消は要求IDを消費しない。
- PythonはEngineの先頭0.43秒から、再サンプリング・HTTP読取後の100ms区間を順に返す。RTCは300msの受信、または正常終端した短音声を再生開始条件とする。正常終端はWAV全体の検証成功を示し、キャッシュ書込の成功を保証しない。
- RTCは未再生PCMが300ms以上ある間、次区間を20ms間隔で再試行する。終端は待たせず、通常の先読み量を300msと最大一区間の合計未満に保つ。待機中の世代変更・終了・対象発話の取消は旧区間の取り込みを中止する。
- Goは一要求を完了するまで次要求を混在させず、開始済み要求をもう一度開始しない。
  世代変更では検証状態と未送信音声を破棄し、旧世代の遅着を拒否する。
- 診断の `synthesis_received`等の合成件数はPCM区間数ではなく要求単位で数える。完了は終端の受理で判定する。

### 互換性確認用の固定データ

- 固定データ: `sincromisor-server/sincro-rtc/internal/pipeline/protocol/testdata/*.msgpack`
- 構成情報: `sincromisor-server/sincro-rtc/internal/pipeline/protocol/testdata/manifest.json`
- Python生成処理
  `sincromisor-server/sincro-rtc/internal/pipeline/protocol/testdata/generate_fixtures.py`
- Go生成側補助処理
  `sincromisor-server/sincro-rtc/internal/pipeline/protocol/testdata/generate_go_payloads.go`

固定データは現在の `sincro_models`クラスと `to_msgpack()`から固定ID、時刻、テスト用音声バイト
だけを使って生成する。生成処理の `--check`は一時ディレクトリへ再生成し、固定データと
構成情報のバイト差分を検出する。固定データを手編集しない。

### 復号時の検証

- 送受信データの最上位の値は文字列キーを持つ単一のマップとし、空送受信データ、最上位がマップでないデータ、
  文字列以外のキー、後続のオブジェクト・バイト列を拒否する。
- 通信上のすべてのフィールドでキーの存在を要求する。Pydantic既定をGoで補完しない。
- 入れ子のマップを含む未知キーは、Python生成側のフィールド追加に対する前方互換性
  のため無視する。
- 必須list/binaryの `nil`、フィールド型不正、バイナリフィールドのテキスト、
  音声認識処理タプルの要素数/型不正を拒否する。
- エラーはモデル名と `$`または `ProcessorResult.response_message.speech_id`のような
  固定フィールドパスを含め、音声、認識文、チャット本文の値を含めない。
- 復号結果のbinary/listと `TextProcessorResult`の未加工の送受信データはGo側が所有する
  防御的コピーとし、呼び出し元が入力スライスを変更しても結果を変えない。

## エラーの扱い

- 長さ0のWebSocketバイナリメッセージは不正な要求として拒否し、復号失敗を記録して接続を終了する。
  正常な終了にはWebSocketの終了手順を使う。認識器・文章処理器・音声合成器へ空データを送って接続を
  正常終了させていた利用側には破壊的変更となるため、終了手順へ移行する。
- Goクライアントは接続断、復号エラー、送受信処理の失敗を終了イベントとして調停器へ通知する。
- 調停器は通信の異常を検知し、4接続を再作成する。異常の切り分けにはサービス名と理由を含む構造化ログを使う。

### Goパイプライン調停器

`sincro-rtc/internal/pipeline/client`は、上表と同じ4エンドポイントへ
`github.com/coder/websocket`のバイナリメッセージだけで接続する。Extractorは接続直後に初期化MessagePackを
1件送り、その後は20 ms単位の16 kHzモノラルs16le未加工PCMだけを送る。他の3クライアントは
`internal/pipeline/protocol`の限定DTOを使い、TextProcessor応答は復号時に保持した元バイト列を
VoiceSynthesizerへ変更せず転送する。

各クライアントは1接続につき受信処理を1つ、同期書き込み処理を呼び出し元側に1つだけ持つ。読み書き送受信データにはサービス別の
有限上限を適用し、アプリケーションのテキストメッセージ、復号失敗、受信失敗、相手側終了を回復不能な失敗とする。
Goは受信処理中にWebSocketライブラリで相手のPingへPongを返す。接続・書き込みの本番既定は5秒、
終了接続交渉は2秒で打ち切って下位ソケットを強制終了する。これらの本番値はGoパッケージの
`DefaultConfig`をコード正本とし、テスト用設定では正数の範囲で短縮できる。

文章処理接続ではGoが受信可能な間にPing/Pongで生存を監視する。受信が止まると、その時の応答期限は失効する。
Python側のPingと監視の詳細は [TextProcessor設計](../backend/services/text-processor.md#再生待ち中の接続維持) を参照する。

個別クライアントは再接続、再試行間隔、世代、4接続の一括再初期化を行わない。`Connect`へ渡したコンテキストまたは明示
`Close`が受信処理を停止し、goroutine終了待機と結果・イベントチャネル終了まで完了させる。

`internal/pipeline`のCoordinatorは4クライアントをExtractor、Recognizer、Processor、Synthesizerの順で接続し、
全接続の`Activate`が成功した場合だけ同じ世代として公開する。途中失敗と公開前イベントは接続途中のクライアント一式を逆順に終了し、
世代を変えずに新しいクライアント一式で再試行する。`running`中の終了イベントは同時に1つだけ行う再初期化へ集約し、
旧世代の処理に取消を通知する。出力ロック下で世代を進め、それから旧接続と一時的なキュー、処理中の状態を回収する。
`Activate`へ渡すコールバッククロージャはクライアント一式公開時の世代を捕捉する。結果とイベントコールバック、
外部出力キューへの追加は捕捉値と現在値を再確認し、旧世代を次段へ渡さない。旧世代の結果を破棄したログは
サービス名とサービス別の累積破棄件数だけを持ち、認識文、音声、チャット本文、原因エラーを含めない。

ブラウザ入力は20 ms、16 kHz、モノラル、s16leの640-byteフレームだけを受ける。`running`以外では保存せず拒否し、
`running`中は25フレーム（500 ms）の上限付きのキューで最古の未送信フレームだけを破棄する。テキスト / 合成区間の出力は
各16件で順序を維持し、送信先の詰まりが5秒続いた場合は、通知せずに破棄するのではなく再初期化の理由にする。外部チャネルはセッション生存期間で
交換せず世代情報で包んだ値を返し、再初期化同期点でバッファ済み旧要素を排出する。PCM容量超過も
Coordinatorがキュー交換とは独立したセッション累積値として所有し、Extractorのサービス名と累積破棄件数だけを記録する。

Go→Recognizerの `SpeechExtractorResult`は、同じ発話の未送信差分を複数まとめてよい。音声は受信順で重複なく連結し、`sequence_id`・`confirmed`・`start_at`は末尾の抽出入力を代表する。発話境界・音声形式を越えて結合せず、確定までの全PCMを一度ずつ送る。認識器は発話内で差分を累積し、受理した要求ごとに同じ識別情報の結果を1件返す。通番は厳密に増加するが連番である必要はない。Goは送信済み未応答を1件とし、未送信通番の結果待ちは作らない。

確定チャット履歴だけをセッション状態に保持する。暫定認識、現在のユーザーメッセージ、
未完了処理器応答、未送信TTSは世代状態であり再初期化時に破棄する。Processorの中間結果は
要求履歴との完全一致、最終結果は要求履歴を接頭辞とする応答追加済み履歴との完全一致を
検証した場合だけ受理する。セッション履歴には有効な確定認識と最終応答を文字出力キューへの受理順に1件ずつ追加する。
認識結果はモデルの終端記号 `</s>` を除いた本文にUnicodeの文字または数字がある場合に会話入力として受理する。空の認識結果も要求との照合・発話の終了に用いる。
無効な確定認識では履歴追加・文章処理要求を行わず、同じ発話の未採用投機を破棄する。暫定・確定を問わず無効な本文は空文字列として同じメッセージIDで字幕に通知する。
**破壊的変更（入力の受理条件）**: `TextProcessorRequest.request_message.message` は通常・投機要求ともにUnicodeの文字または数字を1文字以上含むことを要する。無効な要求は文章処理の入力境界で拒否し、既存の不正要求時の接続終了・世代回収処理へ進む。RTCと文章処理を同時更新する。
再初期化を予約すると、新しい入力を止めて配送待ちを解除する。すでに配送中の文字がキューに入った場合は履歴への追加を完了してから世代を切り替える。新世代はこの確定済み履歴を引き継ぐ。出力待ちで破棄された結果は履歴にも次段の要求にも使わない。
返答を待つ間に次の発話が確定した場合、その発話と後から届いた返答の両方を次の要求に含める。
最後に受理したExtractorの発話IDと系列IDもセッション状態として保持する。系列IDは世代をまたいで
厳密な単調増加とし、新世代の最初の発話IDは直前世代より大きい値だけを受理する。
重複または逆行は通信規約失敗として、その結果が届いた現在世代を再初期化する。

Extractorの初期化要求に採番起点 `start_speech_id` と `sequence_offset` を含める。
初回接続と抽出結果受理前の再接続では両方0とする。
抽出結果を受理済みなら、調停器は最後に受理した発話IDに1を足した値を `start_speech_id`、
最後に受理した通番を `sequence_offset` として渡す。
Extractorは新しい発話をこの発話IDから始め、最初の結果の通番を `sequence_offset + 1` とする。
未完了発話のPCMやVAD・終端判定の状態は引き継がない。接続試行の失敗では番号を進めない。
両起点は非負の符号付き64ビット整数で、`sequence_offset` は1を加算できる上限までとする。
番号を表現できなくなった場合は接続を終了する。

この追加は、同一セッションでの再接続に関わる破壊的変更である。
旧Goからの初期化で項目が欠けた場合は両方0として処理する。
旧Extractorは新項目を解釈せず0から採番するため、新Goと組み合わせた再接続は成立しない。
GoとExtractorは同時に更新する。フロントエンドへ送る発話IDの形式は維持する。

各接続試行の失敗段階・相手・待機時間と、復旧・取消までの時間を記録する。公開前の最初の切断原因は後続接続の取消で上書きしない。

再試行は1秒上限から始まる全待機範囲でのランダムな揺らぎで、試行5以降は上限が30秒となる。`Close`またはStartコンテキスト中断は
再試行待機処理、世代goroutine、クライアントを中断 / 終了待機し、全生成側終了後に外部チャネルを終了する。
通常経路ではこのCoordinatorがPionセッションに統合される。

接続終了イベントは操作、受信した終了コード、既知の理由分類を再初期化ログへ渡す。終了フレームがなければコードは補わず、未知の終了理由や例外の原文は出さない。明示終了と親の取消は従来どおり終了イベントを作らない。

内部処理の再初期化は`cause=runtime_error`を維持し、`operation`で検証・次段送信・文字出力・音声出力を区別する。`reason`は`invalid_data` / `write_failed` / `backpressure_timeout`、`peer`は失敗した段階の相手とし、保持中の発話IDを添える。認識器への送信失敗を抽出器の失敗とせず、通常取消は新しい障害に数えない。

再初期化の`pipeline_interrupted`は旧世代の処理終了を待って、`synthesis_sent`（TTS送信成功）、`synthesis_received`（現世代での合成結果受理）、`synthesis_unreceived`（差分、下限0）を一度記録する。送信失敗で配送が不確かな要求は成功数へ含めない。`discarded_text`と`discarded_audio`は世代更新時に内部出力キューから実際に取り除いた数であり、消費済み出力・旧世代の遅着とは区別する。件数は世代ごとに初期化し、結果未受信をブラウザーの再生欠落数と解釈しない。

Pythonの接続IDは各サービス内での診断用であり、MessagePackには含めない。接続開始・終了と、受信済みIDを操作段階へ対応付ける。終了コードや理由を取得できない場合は推測せず、後始末の失敗は元の処理失敗と別に記録する。

## 時間切れ・再試行

- Goクライアントは受信処理で接続の終了・失敗を検出する。通常の応答がない時間だけでは切断しない。
- 音声合成のPython側は、受信可能な間だけPing/Pongで監視する。ローカルの受信停止中はPing予約とPong期限を破棄し、再開後は新しいPingで判定する。監視の既定値と終了処理は [VoiceSynthesizer設計](../backend/services/voice-synthesizer.md#受信抑制と接続監視) を参照する。
- 調停器は1秒起点、最大30秒程度の再試行間隔で4接続を再作成する。
- 過負荷時は低遅延を優先し、古いフレームの破棄を許容する。
- Go個別クライアントは自動再試行しない。上位調停器が終了イベントを受け、4接続を同じ世代で
  作り直す責務を持つ。

## バージョン管理

- msgpackモデルに破壊的変更を入れる場合は、全下流サービスとGoパイプライン調停器を同一タスクで更新する。
- WebSocketパス変更はDocker Compose、Consulサービス名、代替処理設定も同時に確認する。

## 検証項目

| 観点          | 確認内容                                   |
| ------------- | ------------------------------------------ |
| Extractor     | 初期化要求と音声フレーム送信が成立する     |
| Recognizer    | 音声区間から確定 / 暫定結果が返る          |
| TextProcessor | `talk_mode`別パスで応答が返る              |
| Synthesizer   | 応答テキストから音声フレームが返る         |
| 再接続        | 1系統切断後に4接続を新世代で一括再作成する |

## 発話取消と投機的LLM生成制御（破壊的変更）

文章処理要求・結果と逐次合成区間では `attempt_id`（1以上のint64）が必須となる。調停器が世代内で1から単調増加採番し、結果と全合成区間が同じ値を引き継ぐ。旧形式との通信互換性はない。

両サービスへの既存WebSocketに `control="cancel"`、`session_id`、`speech_id`、`attempt_id`（`nil`なら全試行）、`reason`（`barge_in`、`superseded`、`client_cancel`）を持つ制御マップを送る。型・値・接続のセッションIDの不一致は接続異常となる。

投機的LLM生成（`chat` モード・オプトイン）では、既存の `TextProcessorRequest` を `confirmed=false`・新規 `attempt_id` で送信し、`/api/v1/TextProcessor/{talk_mode}` 上に次の 2 種の制御マップを追加する（破壊的変更であり `sincro-models`・`sincro-rtc`・`text-processor`・互換性固定データを同時更新する）。

| 方向               | モデル                      | 必須フィールド                                                                                                                                   |
| ------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Go → TextProcessor | `PipelineCommitControl`     | `control: "commit"`、`session_id: string`、`speech_id: int64`（`>= 0`）、`attempt_id: int64`（`>= 1`）                                           |
| TextProcessor → Go | `PipelineSpeculativeFailed` | `control: "speculative_failed"`、`session_id: string`、`speech_id: int64`（`>= 0`）、`attempt_id: int64`（`>= 1`）、`reason: string`（固定語彙） |

- `PipelineSpeculativeFailed.reason` の固定語彙は `"timeout"` / `"remote_error"` / `"remote_abort"` / `"invalid_stream"` / `"unexpected_eof"` / `"failed"` とする。未知の `control` 値・理由語彙・`session_id` 不一致は接続異常（世代再初期化）とする。
- `TextProcessorResult.Raw` は採用後も再符号化せず `VoiceSynthesizer` へ転送する。`VoiceSynthesizer` は `confirmed` に依存せず `voice_text`・`speech_id`・`attempt_id` のみで処理するため既存の連番・8枠・取消契約を維持する。

合成区間の `cancelled` は必須のboolであり、取消終端だけ`true`となる。取消終端には空のPCM・本文・モーラを載せる。未送信要求は`sequence`と`sample_offset`が0、送信中の要求は次の`sequence`と送信済みサンプル数を返す。要求連番の順に終端を返し、Goの未完了枠を解放する。

## 認証済み話者IDとロールの伝播（破壊的変更）

**破壊的変更**: `TextProcessorRequest` へ必須フィールド `speaker_role: string`（固定語彙 `"admin"` / `"member"` / `"guest"`）を追加した。`sincro-rtc` は RTC セッション所有者の確定済み `(user_id, display_name, role)` を `ChatMessage.speaker_id`・`ChatMessage.speaker_name`・`TextProcessorRequest.speaker_role` へ設定して送出する（`SINCRO_AUTH_MODE=disabled` 時は `local-default` / `""` / `"member"`）。`sincro-models` と Go 符号化境界は未知の `speaker_role` および欠落を検証で拒否する。`ChatMessage`・`TextProcessorResult`・`VoiceSynthesizerChunk` のスキーマは変更しない。`text-processor` は `family` バックエンド呼び出し時のみ `X-Sincro-Speaker-Role` ヘッダーへ転送し、`specialist` / `worker` バックエンドと `sincro` モードへ影響を与えない。

## 参照

- `documents/design/contracts/frontend-rtc.md`
- `documents/design/archive/legacy-flat/networking_websocket.md`
- [Passkey認証とユーザー・ロール管理の統合設計](../architecture/passkey-auth-and-roles.md)（`TextProcessorRequest.speaker_role` と認証済み話者識別子の伝播設計）
