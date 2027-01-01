# バックエンドサービス: VoiceSynthesizer

## 要約

- VoiceSynthesizerはTextProcessorの応答テキストを音声フレームへ変換する下流サービスである。
- 出力音声はGoパイプライン調停器とPion RTCを通じてWebRTC音声トラックでフロントへ返る。
- WebSocket / msgpack契約は `contracts/audio-pipeline-websocket.md`を正本とする。

## 起動時の合成方式の選択

`SINCRO_SYNTHESIZER_ENGINE` は `voicevox`（既定）、`irodori`、`chibi` のいずれかを指定する。VOICEVOX のときだけ外部の合成・解析サービスを探索し、完全音声用の API を利用できる。ほかの方式では選んだモデルを読み込み、準備完了を確認してからサービスを登録する。起動できない場合に別方式へ切り替えることはない。

常駐する子プロセスは全接続で共有し、接続終了時にはその接続の要求と保存先への接続だけを解放する。取消や異常終了で子を破棄した場合は、次の要求または死活確認で再起動する。復旧中の死活確認には HTTP 503 を返す。サービス終了時に子と保存処理を回収する。

## キャッシュの利用条件

[保存対象](../../infrastructure/storage.md#合成音声の保存対象)は逐次合成と完全音声で共通とする。`short` では要求の `message` が `SINCRO_SYNTHESIZER_CACHE_MAX_CHARS`（正の整数、既定16文字）以下のときだけ参照・保存する。対象外の音声はキー生成、保存用のPCM蓄積、S3からRedisへの昇格を省く。対象の音声は従来の解析版照合と保存条件を満たした場合だけ再利用する。

## 常駐するローカル合成プロセス

`LocalWorker` はサービス全体で一つの子を所有し、[Irodoriの標準入出力仕様](https://github.com/nyosegawa/irodori-cpu/blob/v0.2.1/docs/worker.md)のうち、起動、合成、区間、終端を使う。48kHzモノラルの16ビットPCMを最大1秒ずつ受け取り、連番と総標本数を検証する。標準エラー出力やエラー応答の原文を転記しない。

接続とは独立した番号を採番し、同期読取りスレッドで直列処理する。起動、受付待ち、要求の入出力にそれぞれ期限を設ける。待機中の取消はその要求だけに作用する。実行中の取消、反復の中断、プロトコル異常では子を回収して次の要求で再起動する。サービス終了時は配信処理の回収後に子を閉じる。

## 合成エンジン

`SINCRO_VOICEVOX_CPU_THREADS` でVOICEVOXのCPUスレッド数を指定する。未指定時は4とし、空欄や正の整数以外の値はConsulへの登録前に拒否する。

Composeは公式 [VOICEVOX ENGINE 0.26.2](https://github.com/VOICEVOX/voicevox_engine/releases/tag/0.26.2) をリリースタグ（`ENGINE_VERSION=0.26.2`）で取得し、Linux CPU/x64用にビルドする。
公式版にない段階拡大は `Docker/voicevox/streaming-ramp.patch`で追加し、適用不整合はビルド時に拒否する。
2026-12-20に公式リリース・ソースを確認し、既存の逐次合成契約を維持する範囲で採用した。
ビルド入口は `Docker/voicevox/Dockerfile`で、外部のローカル作業コピーは不要である。

| 構成要素                     | 採用版                                                |
| ---------------------------- | ----------------------------------------------------- |
| Python / uv                  | 3.14.11 / 0.13.15、公式Engineの `uv.lock`で依存を固定 |
| Core / VOICEVOX ONNX Runtime | 0.17.1 / 1.23.2、配布物のSHA-256を検証                |
| モデル                       | VVM 0.17.1の `0.vvm`、SHA-256を検証                   |
| 公式リソース                 | リリースタグ `0.26.1`                                 |

公式EngineのPython指定はパッチ版まで固定されているため、`Docker/voicevox/python-runtime.patch`で
`pyproject.toml`と `uv.lock`のPython要求だけをマイナー範囲（`>=3.14,<3.15`）へ緩める。
依存パッケージの版・取得元・ハッシュは変えず、パッチ適用失敗時はビルドを停止する。
Python基底イメージのマイナー版を更新するときは、このパッチも合わせて見直して実合成を確認する。

`0.vvm`で既定のスタイルID `0`を提供する。他のモデルのスタイルを使う場合は、同じ固定版の
モデルとチェックサムをDockerfileへ追加してから切り替える。
Engine、Core、ランタイムのライセンス、Python依存の同梱情報、公式リソースの利用規約を最終イメージに保持する。
辞書はビルド時に取得し、UID 10001の非rootユーザーで起動する。

実際に取得したEngineの採用版は `dev.sincromisor.voicevox.engine.version`ラベルで、解決された実コミットSHAは `/opt/voicevox_engine/ENGINE_REVISION`で確認する。
イメージ内の `engine_manifest.json`の版には `${ENGINE_VERSION}+sincromisor.`に続けて同じSHAとパッチSHA-256の先頭12桁を含める。
パッチの完全なSHA-256は `/opt/voicevox_engine/STREAMING_PATCH_SHA256`に保持する。上流由来の `/version`は `latest`を返し、HTTPの `/engine_manifest`には版の項目がないため識別には使わない。
`/core_versions`も話者メタ情報由来の `0.17.0`を返す。Core実体の版は共有ライブラリーの `voicevox_get_version()`で `0.17.1`と確認する。
Sincromisor公開元を示す `org.opencontainers.image.revision`とは区別する。

`/streaming_synthesis`は固定長の `segment_length`と、段階拡大用の任意の `max_segment_length`を提供する。
会話では `segment_length=0.43`、`max_segment_length=2.4`を指定し、0.43→0.86→1.72→2.4秒に拡大する。
先頭は採用Engineの40フレームで、24→48kHz再サンプリング後に19,920サンプルとなる。44byteのWAVヘッダーと9,600byteのHTTP読取、100msのPCM区間化を通しても、次の生成区間を待たず300ms分を転送できる。0.3秒指定では28フレームから13,280サンプルとなり、このHTTP経路で先に転送できるのは100msだけである。
通常の会話では[選択した取得先](#クエリ取得先の選択)から得たクエリを48kHzモノラルへ設定し、`/streaming_synthesis`を段階拡大で受信する。
WAVの形式・宣言サイズ・受信サイズを検証し、生PCMを区間ごとにWebSocketへ送る。全体のOpus変換・保存を待たず、
Goが順次バッファへ載せて20msごとにOpus符号化する。区間モデルは [音声パイプライン契約](../../contracts/audio-pipeline-websocket.md#合成音声の区間転送) を正本とする。
完全音声を要求する既存の `get_voice`と `/synthesis`による生成も、キャッシュ・診断用の経路として保持する。

ビルド・HTTP・利用側の再現手順と移行判断は [更新タスク](../../../../tasks/infrastructure/task-261024000805-voicevox-026-upgrade/task.md) に記録する。
上流が同等の段階拡大を提供した場合は、引数・入力拒否・波形連続性の回帰試験を確認してパッチを除去する。

## 対象範囲

- 対象
    - VoiceSynthesizerサービス境界
    - 応答テキストから音声フレームへの変換
    - Goパイプライン調停器への結果返却
- 非対象
    - フロント側再生UI
    - TextProcessorの応答生成

## 責務

- TextProcessorの出力を受け取る。
- 音声合成バックエンドを呼び出す。
- `VoiceSynthesizerChunk`の列としてGoパイプライン調停器へ返す。

完成音声のキャッシュはRedis、S3の順に取得する。逐次配信ではS3で復元したWAVの正常EOFまで検証した後、Redisへの有効期限7日の昇格を予約する。今回の取得元は昇格後もS3として記録する。読取り順序、Redisの読取・復号失敗の伝播、S3接続失敗時の生成への代替は維持する。

保存と昇格は、Processが所有する [VoiceCacheWriter](../../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/cache_writer.py) へ渡す。最初の接続で既存のサービス発見から保存先を得て、専用のRedis/S3クライアントと保存スレッドを作る。接続ごとの読取クライアントや合成用HTTP Sessionは共有しない。

予約中・実行中を含め最大4件・48MiBとし、DTOと本文なしの診断IDの保持量を計上する。完成WAV、保存用の深いコピーとMessagePack直列化分を見込んだ枠を、WAV生成・コピーより前に予約する。満杯なら `queue_full` として完成WAVの生成とキャッシュ書込みを省略し、PCM・正常終端・次要求は継続する。詳細な成功ログは音声を持たないクエリと再生時間から記録する。コピー失敗でも枠を返し、自動再試行や無制限投入は行わない。

受理前の取消では保存を省略し、受理済みDTOは独立コピーとして後続要求の更新や接続取消から分離する。Processの正常終了では新規受付を止め、予約中・受理済み書込みを回収してから専用クライアントを閉じる。保存完了前の反復要求による重複生成は許容する。

正常終端はWAV検証の成功を表し、キャッシュ保存成功は保証しない。保存失敗・省略は本文なしの `voice_cache_operation` で会話の成功と区別する。`stage=queue` は受渡し後の書込待ち、`stage=write` は保存先ごとの実行、`stage=submit` は受理前の失敗・省略を表す。保存対象のキー、DTO、Redis期限とS3への昇格方針は維持する。

### 口形用モーラ列の生成

`VoiceSynthesizer`はクエリ取得、句末休止長の調整、逐次WAV生成を調停する。完全音声用の経路では音声形式の変換も行う。
[streaming_mora_timing.py](../../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/streaming_mora_timing.py) は、
固定Engineと同じ音素フレーム位置から会話用の口形列を作る。前後の無音、休止長と倍率、速度を反映し、
子音と母音をそれぞれ93.75fpsで偶数丸めしてからモーラへまとめる。48kHz出力では1フレームが512サンプルとなる。
疑問文末尾の同母音延長は最後のモーラへ加え、文字を二度表示しない。区間境界やWAV完成後の時間伸縮には依存しない。

完全音声用の [mora_timing.py](../../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/mora_timing.py) は、
既存のクエリ秒数による列を維持する。どちらもクエリを変更せず、休止と前後無音には口形・表示文字を付けない。
Engineの音素配置を変更する場合は、会話用の丸め・速度・疑問文補正と実WAVのサンプル数を同時に確認する。

## 運用ログ

共通JSONLを使い、`SINCRO_LOG_SYNTHESIS_ENABLED`（既定`true`）で本文と生成条件の詳細を切り替える。
生成・Redis・S3の取得元と要求・結果を区別し、WebSocketで保持する会話・発話・シーケンスIDを記録する。
この設定が無効でも、本文を含めずに成功・失敗を記録する。HTTP失敗は状態コードだけを保持し、URLや例外値は記録しない。
キャッシュ保存・返却音声・MessagePack契約は設定に依存しない。
VOICEVOXの中央ログの除去とDocker原本の扱いは[ログ設計](../../infrastructure/logging.md#音声生成)を参照する。

## 変更時の確認

- 音声フレームモデルを変える場合はGoパイプライン調停器とWebSocket契約を同時に更新する。
- 音声合成の提供元や設定を変える場合はDocker Compose環境変数と機密情報の取り扱いを確認する。
- テロップ / 口形同期との関係を変える場合はフロントエンドのキャラクター動作とRTC契約を確認する。

## 参照

- `documents/design/contracts/audio-pipeline-websocket.md`
- `documents/design/backend/services/text-processor.md`
- `documents/design/archive/legacy-flat/backend_voice_synthesizer.md`

本文ログ設定によらず、`synthesis_processing`は開始と取得元付きの結果・`duration_ms`を残す。`synthesis_operation`はクエリ作成（`audio_query`）、WAV生成と時刻整形（`synthesis`）、音声変換（`encode`）の結果・所要時間・安全な原因を記録する。

逐次配信の `synthesis_delivery` と `synthesis_processing` の終了結果には、取得元 `cache`（`generated`、`redis`、`s3`）と、要求受理から先頭データ区間（`sequence=0`、`final=false`）のWebSocket送信完了までのミリ秒 `ttfa_ms` を記録する。先頭データ送信完了前の失敗・取消では `null`、送信完了後の失敗・取消では計測済みの値を保持する。本文ログ設定によらず記録する。

`voice_cache_operation`は読取（復号込み）または書込全体の`duration_ms`を持つ。Redis/S3の読取・復号・書込を区別し、キー不存在と権限拒否・接続失敗・破損を分ける。会話・発話IDを付け、キー・本文・音声・例外文字列は記録しない。S3読取の生成への代替、保存失敗時の継続、破損キャッシュの例外伝播は従来どおりとする。opusenc/fdkaacの非ゼロ終了・起動不能は共有 `audio_command_failure`で記録する。診断はstderrの先頭64 KiBを固定語彙へ置換し、原文を出さない。コマンドの実行回数や既存の出力取得方法は変えない。

## クエリ取得先の選択

`SINCRO_SYNTHESIZER_QUERY_SOURCE`（`--query-source`）の既定値は `japanese_analyzer`。標準構成で起動する[日本語解析サービス](../../infrastructure/compose.md#日本語解析サービス)を使い、最初の同期読取りでConsulの正常な `JapaneseAnalyzer` 1件と [状態APIの方式・版](japanese-analyzer.md#版識別子と代替の識別)を解決する。VOICEVOXの `/audio_query` へ直接接続する構成へ戻す場合は `direct` を指定する（日本語解析サービスを探索しない）。
同じ接続では参照版を再利用し、キャッシュ未命中時だけ原文と話者を送る。通常応答で版違いを検出したら次の要求で再探索する。命中だけが続く場合は変更を検出できないため、更新後すぐに新しい版を使うには再接続する。
逐次・完全音声とも無音・休止長をここで揃え、合成は常にVOICEVOXへ直接送る。

- 未登録、探索・状態取得失敗、クエリ取得時の接続不能・時間切れ・503では、当該要求を即座にVOICEVOX直接合成へ代替し、接続先と版を破棄してクールダウン（`SINCRO_SYNTHESIZER_ANALYZER_RECOVERY_COOLDOWN`、既定15秒）へ入る。
- クールダウン中、または直近で直接代替した発話（同一 `speech_id`）の途中チャンクでは再探索を行わず直接合成を継続し、同一発話の途中で読みが変わることを防ぐ。クールダウン経過後の新しい発話境界（`speech_id` 変化時）で `JapaneseAnalyzer` の再探索と `/statuses` 版照合を行い、実解析の成功または解析版キャッシュ命中をもって同一WebSocket接続のまま自律復帰を確定する（`/statuses` や直後の `audio_query` で再失敗した場合は `recovery_attempt=true` として再びクールダウンへ入る）。
- サービス内の代替結果はそのまま使う。4xx、502・504、その他の非200（503を除く）、不正なクエリは再送せず生成失敗とする。時間切れ時に先方で進行中の処理は取り消せない。
- `synthesis_operation` の `stage=audio_query` に取得元 `query_source`（`direct` / `japanese_analyzer`）、代替有無 `fallback`（不明ならnull）、通信相手 `peer`（`voicevox` / `japanese_analyzer`）を記録する。代替発生（`action=fallback`、段階・原因・HTTP状態・`cooldown_seconds`・`recovery_attempt`）とクールダウン／同一発話スキップ（`action=skip`、`reason=cooldown|same_speech`、`remaining_cooldown_ms`）は `synthesis_query_fallback`、自律復帰は `synthesis_query_recovery`（`outcome=recovered`、`stage=audio_query|cache`、`analyzer_mode`、`analyzer_version`）で記録する。いずれも本文・カナ・URLを含めない。

## HTTP接続の所有と待機上限

接続ごとのVoiceVoxがRequestsのSessionを所有し、連続要求で接続プールを再利用する。APIごとの応答はその場で解放し、WebSocket終了時にWorker、VoiceCacheManager、VoiceSynthesizerの順で終了を伝えてSessionを閉じる。解析を選択した場合は別のSessionを接続の `ExitStack` に登録し、自律復帰時も同じSessionを再利用する。初期化途中の失敗でも取得済みの資源を逆順に解放する。

VOICEVOX直接通信は接続5秒・読取り30秒、日本語解析サービス通信は会話応答性を優先して分離した待機上限（`SINCRO_SYNTHESIZER_ANALYZER_CONNECT_TIMEOUT` 既定1.5秒、`SINCRO_SYNTHESIZER_ANALYZER_READ_TIMEOUT` 既定3.0秒）とし、いずれも自動再試行しない。解析先のリダイレクトも追わない。クエリ取得後、直接接続への代替前、合成前に取消を確認する。VOICEVOX直接通信の非成功は本文・URLを含めないProtocolErrorで伝え、タイムアウトは既存の生成失敗経路へ伝播する。

## 逐次生成・キャッシュ・接続終了

Workerは一要求ずつ処理し、同期イテレーターから次のPCM区間を得る処理だけを `asyncio.to_thread`へ渡す。
次区間を先読みする無制限のキューは作らず、WebSocket送信を待ってから次の読取へ進む。
送受信と要求・区間IDの管理は接続のイベントループが所有する。

前無音100msは同じ `speech_id` の先頭音声要求だけに付け、後続要求では0msとする。後無音100msと既存の句読点休止は維持する。先頭判定は先頭データ区間を実際に送信した発話で更新し、本文なしの確定通知と未送信の取消要求では進めない。次の発話IDと新しい接続では前無音を戻す。キャッシュ命中でも同じ判定を使う。

HTTP応答は同期イテレーターが所有し、正常完了、受信失敗、取消後の回収で閉じる。
親取消は実行中の同期I/Oを直接止めないため、取消を記録し、進行中の読取を回収してからイテレーターとSessionを閉じる。
HTTP接続5秒・読取30秒の既存上限を維持し、WebSocket送信にも30秒の上限を設ける。
切断や不正なWAVでは正常終端を送らず、Goの世代更新で未送信区間とモーラを破棄する。

直接接続の逐次生成用キャッシュは `streaming-pcm-v2/<前無音秒数>/<後無音秒数>/` を既存キーへ付け、48kHzモノラルの完全WAVとクエリ・モーラを
既存の `VoiceSynthesizerResult`形式で保持する。Redis・S3とも無音条件を区別し、旧 `streaming-pcm-v1` と旧Opus等のエントリーは削除も読取代替もしない。完全音声用の既存キーと経路は維持する。
要求全体120秒の上限内で蓄積し、Content-LengthとWAVサイズの整合、正常EOFと取消されていないことを確認し、正常終端を送信した後に保存を予約する。
途中失敗では保存しない。命中した完成WAVも同じPCM区間へ切り出すため、Goの再生経路は生成時と共通である。

[日本語解析サービス](japanese-analyzer.md)を使う要求では、[キャッシュ条件](../../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/analysis_cache.py)を要求ごとに作る。
直接接続だけが条件なしで動く。逐次では `StreamContext.analysis`、完全音声では `get_voice` の `analysis` に同じ形式の条件を渡し、GoとのMessagePackには追加しない。
`expected` は状態応答の方式と版（モデル・辞書・調整規則を含む）で、2要素のJSON配列をSHA-256でハッシュ化する。
Redis・S3とも `analyzer-v1/<ハッシュ>/` の下に逐次用キーまたは `complete/<前無音秒数>/<後無音秒数>/<既存キー>` を置く。
参照版を特定できないとき（障害代替中・クールダウン中・未復帰中を含む）は、解析版キャッシュへの混入防止に加えて、一時障害時の代替音声が `query_source=direct` 用の通常キャッシュ空間へ混在しないよう、直接用キーを含めRedis・S3双方の読取りと保存を明示的に抑止する。発話境界で自律復帰して参照版が確定した要求から、解析版キャッシュの読取りと保存を再開する。S3命中時の昇格にも参照時のキーを使い、クエリを再生成しない。

未命中ならクエリの取得側が同じ条件に実際の方式・版を `actual` として記録し、代替有無を `fallback` に設定する。
参照版と一致し代替なしと確認できた音声だけを保存する。サービス内の標準代替、障害時の直接接続、版違い、応答情報不足は音声だけを返す。
非同期保存には要求時に確定したキーを含む派生型を深くコピーして渡す。

ProcessはWorkerの終了後にcloseを呼び、合成用Session、任意の解析用Session、S3、Redisを逆順に解放する。
構築途中の失敗でも取得済みクライアントを閉じる。RedisとS3はいずれも接続5秒・読取30秒、自動再試行なしとし、
完全音声経路の外部変換30秒上限を維持する。これらは処理全体の一律期限ではなく各I/Oの待機制限である。

## 受信抑制と接続監視

Processは `uvicorn.run` の `ws` に [BackpressureWebSocketProtocol](../../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/backpressure_websocket.py) を指定する。UvicornのSansIOが要求の滞留で受信を停止した間は、Ping送信予約とPong待機を回収する。要求キューが空になって受信を再開したら、停止前の待機を引き継がず新しいPingで監視を始め直す。遅れて届くPongは現在のPingのペイロードと一致しなければ無視する。

受信可能な間は採用中Uvicornの既定値（Ping間隔20秒、Pong期限20秒）で監視し、無応答を1011で切断する。タイマーと待機状態は各接続が所有し、同じイベントループの単調時計を使う。通常のClose、接続断、サーバー停止で回収し、終了時の受信再開では監視を再開しない。合成中にキューが滞留している間は相手の無応答も判定しないが、合成I/Oには上記の待機上限がある。

この補正は受信抑制と生存確認の連動に限る。逐次合成、取消時の同期処理回収、Uvicornのメッセージ容量制限と受信抑制を維持する。上流が同じ競合を修正し、実ワーカーの滞留・監視再開とタイマー境界の回帰試験を通った段階で補正を置き換えられる。

## 発話取消

受信と合成を分離する。未処理要求は16件まで、取消対象は64件まで保持する。取消対象の待機要求はHTTPを発行せず終端を返し、合成中はチャンク境界で中断する。取消された音声はキャッシュへ保存しない。

通信の破壊的変更は[音声パイプライン契約](../../contracts/audio-pipeline-websocket.md)を参照する。

## Irodoriの実行環境

Linux x64向けのビルドターゲット `irodori` は[公式リリース v0.2.1](https://github.com/nyosegawa/irodori-cpu/releases/tag/v0.2.1) のアーカイブをSHA-256で照合して展開する。実行ファイルはApache License 2.0で、配布元のライセンスと説明を同梱する。モデルの準備は[保存領域](../../infrastructure/storage.md#irodoriのモデル)を参照する。

## chibi-ttsの実行環境

ビルドターゲット `chibi` にはNode.js 24.24.0と [chibi-runtime](https://github.com/simulacra-inc/chibi-runtime) 0.6.0を使う。npmのロックファイルで配布物を固定し、[モデルと辞書](../../infrastructure/storage.md#chibi-ttsのモデルと辞書)を専用イメージに含める。起動時に読みと合成の両方で同じ精度を選び、WebAssemblyで実行する。

## 逐次音声の共通処理

エンジンは48kHz・モノラル・符号付き16ビットのPCMと任意のモーラ列を `AudioBlock` で渡す。`pcm_chunks` が最大100msに区切り、先頭だけに本文とモーラ列を載せる。空のモーラ列でも音声の標本数から再生時間を求める。VOICEVOX用の解析版照合や口形計算は専用の経路で行う。非空の音声が正常に終了した場合だけ正常終端を送る。取消時の終端は送信済みの標本位置に合わせ、生成元の終了処理は読取りの回収後に別スレッドで行う。

## Irodoriの合成条件

`SINCRO_IRODORI_MODEL` は準備済みの `irodori-tts-v5-mf` に限定する。INT8、参照音声なし、乱数シード3で発話し、`SINCRO_IRODORI_THREADS`（既定2）、`SINCRO_IRODORI_LOW_MEMORY`（既定true）、`SINCRO_IRODORI_CODEC_DECODER`（既定 `fast-24k`、標準版は `original`）を起動時に指定する。どちらのデコーダーでもworkerの出力は48kHzなので再変換しない。モーラ列は空にする。

## chibi-ttsの合成条件

`SINCRO_CHIBI_PRECISION` で `int8`（既定）または `int4`、`SINCRO_CHIBI_VOICE` で `mio`（既定）または `yamato` を選ぶ。対応しない値は起動時に拒否する。Node.jsの子プロセスが読みと合成を担当し、24kHzの出力を線形補間で48kHzの符号付き16ビットPCMに変換する。モーラ列は空にする。
