# インフラ: ログの保存と検索

## 要約

- 中央保存はVictoriaLogs単一ノードとし、標準の`full`または中央専用の`logs`プロファイルで起動する。
- `compose/logging.yml`が保存先、保持期間、公開先と死活確認の正本である。
- 共通項目を持つJSONLで投入・検索する。各ホストのVectorが収集・送信する。Pythonの対話内容は出力元で記録を切り替える。

## 軽量構成のログ

`sincro-lite` と [chat-lite](compose.md#単一ホストでの軽量チャット) は、初期化コンテナ（`chat-lite` では AgentServer も含む）を含め起動対象の各サービスで Docker の `local` ログドライバーを使う。転送用の設定は残さず、`docker compose logs` で確認する。配布例では会話本文と合成の詳細ログを無効にする。録音・認識結果と合成キャッシュの保存条件は [保存領域](storage.md) で別に管理する。

## 起動と配置

配布設定の`full,chat`では通常の`docker compose up -d`に中央保存も含まれる。
業務サービスは中央の起動・正常性を待たない。分散配置では中央を置く1台だけで`full`または`logs`を選ぶ。
`logs`単独は既存Consulサーバーへ参加するため、`SINCRO_CONSUL_SERVER_HOST`を設定する。

VictoriaLogs `v1.56.0` の公式イメージにHTTP確認用のBusyBoxだけを追加する。
`/busybox wget -q -O /dev/null http://127.0.0.1:9428/health`の成功をDockerの正常状態とする。
`SINCRO_LOG_RETENTION`は既定`7d`で、起動引数の`-retentionPeriod`へ渡す。変更は再作成で反映する。

検索・投入の内部待受は9428、既定のホスト公開は`127.0.0.1:9428`に限る。
`compose/distributed.yml`を選ぶ場合だけ管理IPv4の9428も公開し、そのIPをConsulへ広告する。
管理ネットワークのファイアウォールで参加ホストに制限する。9428は投入専用ではなく検索APIも含む。
非信頼ネットワーク越しには管理VPNまたは認証付きTLS終端を設け、直接公開しない。

## 保存と限界

`victoria-logs-data`名前付きボリュームを`/victoria-logs-data`へ割り当てる。
JSONLは入出力の形式であり、内部はVictoriaLogs専用の圧縮・索引付き保存形式となる。
再作成時も同じボリュームを使う。既存領域の削除や`down -v`を復旧手段にしない。

保持期間外のログは投入時に破棄され、保存済みの日単位の領域も期限に応じて削除される。
保持期間は容量上限ではない。ディスク空き容量を別に監視し、必要なログは期限前に検索APIから退避する。
単一ノード停止中は投入・検索できず、ディスク故障時の複製もない。収集側の永続バッファは中央保存のバックアップではない。

## Consul登録と監視

`consul-logs-registrar`が共有 `consul-agent` へ `SincroLogs`、ID `SincroLogs_<SINCRO_LOG_HOST>` として登録する。
`SINCRO_LOG_HOST`は単一ホストで`local`、複数ホストでは一意の英数字・`_`・`.`・`-`を設定する。
共有エージェントのLAN gossipはTCP/UDP 8311、HTTP 8500とDNS 8600は内部専用である。
登録は共有 `consul-agent` の永続ボリュームと60秒周期の再登録で保持し、10秒間隔・5秒時間切れの`/health`確認を行う。
中央停止時はcritical、復旧後はpassingとなり、停止中も登録を消さない。
エージェントからサーバーへの状態同期が失敗した場合はConsulの再同期まで反映が遅れるため、ローカルの`/v1/agent/checks`とクラスタの`/v1/health/checks/SincroLogs`を区別する。

単一ホストの広告先は`SINCRO_LOG_PUBLIC_HOST=victoria-logs`である。
共有 `consul-agent` はDocker DNS `127.0.0.11`へ再帰問い合わせを行い、コンテナ再作成後のIPをDNS応答へ反映する。
分散用Composeでは `consul-logs-registrar` の広告先を `SINCRO_CONSUL_PUBLISH_HOST` の管理IPv4へ置き換える。
広告先の変更は `consul-logs-registrar` の再作成で反映する。ローカル死活確認は内部のサービス名を使う。
bandogは`SincroLogs.service.consul`のDNS応答も必須監視する。実際の投入成功は別途確認する。

Pythonサービスの登録は `event=service_discovery`、`target_service`、`stage=register` で追う。初回・登録先変更は `outcome=success` と `change=initial` / `address_changed`、失敗は `failed` と `reason`、次の成功は `recovered` を記録する。安定した30秒ごとの更新は、5分経過または状態変化時に `outcome=summary`、`success_count`、`period_start`、`period_end` として出す。終了時は登録済みIDごとに `stage=deregister` の結果を記録する。

RedisとVOICEVOXのシェル登録は `event=service_registration`、`stage=register` / `deregister` を使う。初回成功・アドレス変更・失敗・復旧を個別に残し、安定した更新は5分ごと、または状態変化時に `outcome=summary`、`success_count`、`period_start`、`period_end`（Unix秒）で記録する。失敗は `level=error` と `exit_code`、正常完了は `level=info` で検索できる。フロントエンドは同じ項目で単発の登録と解除を記録する。

S3の登録担当は同じ `service_registration` で、S3の `stage=reachability`（`reachable` / `unreachable`）と、その後のConsul操作（`register` / `deregister`）を別々に記録する。到達不能時も解除の成否を確認する。失敗した操作は毎回 `outcome=failed`、`level=error` とcurlの終了コードを残す。安定時は登録・解除それぞれの成功を5分ごと、または状態変化時に要約する。

## 共通ログ項目

自前サービスは標準出力・標準エラーへ1イベント1行のJSONを出力し、収集側が第三者のテキストも同じ項目に揃える。

| 項目                                                   | 意味                                                 |
| ------------------------------------------------------ | ---------------------------------------------------- |
| `timestamp`                                            | 発生時刻。UTCのRFC 3339。不明な場合はDocker記録時刻  |
| `observed_at`                                          | 収集時刻。UTCのRFC 3339                              |
| `host`                                                 | 明示設定したホスト識別子。コンテナhostnameを使わない |
| `project`, `service`                                   | Composeラベルから取得する配置とサービス              |
| `container_id`, `stream`                               | Dockerの識別子とstdout / stderr                      |
| `level`, `event`, `message`                            | 重大度、イベント識別子、人が読む説明                 |
| `session_id`, `speech_id`, `sequence_id`, `message_id` | 処理が実際に保持する会話識別子                       |

取得できない任意項目は推測で補わない。既存RTC・msgpack契約は変更しない。
投入URLの`_time_field=timestamp`、`_msg_field=message`、`_stream_fields=host,project,service`を使う。
会話IDはストリーム識別子へ加えず、通常の検索項目にする。数値も検索APIのJSONLでは文字列になる。

## 内容の記録切替の契約

Python4サービスは対話設定を受け取り、認識・対話ワーカーが出力元で制御する。音声生成設定はVoiceSynthesizerとVectorへ渡す。

| 設定                              | 既定値 | 対象                                                   |
| --------------------------------- | ------ | ------------------------------------------------------ |
| `SINCRO_LOG_CONVERSATION_ENABLED` | `true` | 音声認識・利用者入力・応答の本文                       |
| `SINCRO_LOG_SYNTHESIS_ENABLED`    | `true` | 読み上げ本文、話者・生成条件、キャッシュ結果、処理時間 |

未指定は有効、指定値は`true` / `false`のみとし、空文字・不正値はキーを示して起動時に拒否する。
設定は独立し、本文を両経路で止めるには両方を無効にする。対象コンテナの再作成で反映する。
自前サービスは出力元で止め、一般の稼働・失敗・状態変化ログは残す。
例外、要求全体、URLなどを経由して本文を迂回出力しない。認証トークン・秘密鍵は常に記録しない。
第三者は公式設定を優先し、止められないものはVectorで除去する。その場合Docker原本に残る範囲を明記する。
設定変更は保存済みログ、Mastraの機能用会話履歴、認識用の音声・結果保存、Redis・S3の音声キャッシュを削除しない。
音声バイナリをJSONLへ埋め込まない。

## 検索と検証

利用者の検索例は[ログ検索ガイド](../../guides/logging-search.md)、記録設定の反映は[ログプライバシー設定ガイド](../../guides/logging-privacy.md)を参照する。
テスト用ログを使う隔離Composeの検証は `scripts/tests/integration/logging-foundation.test.mjs` が担う。
設定・公開先を変える際は標準構成と分散用Compose、Consul登録、bandog、保存領域を同時確認する。

## 各ホストの収集

`compose/log-collector.yml`を標準includeし、既存の`full` / `backend` / `external` / `rtc` / `frontend` / `chat` / `s3` / `translate` / `analyzer`と中央用`logs`へVector・Caddy・ログ監視（`log-observer`）・ログ収集登録コンテナ（`consul-logging-registrar`）を同梱する。
同じホストの担当プロファイルを複数指定しても各1インスタンスである。`COMPOSE_PROJECT_NAME`をVectorへ渡し、そのComposeプロジェクトのラベルだけを収集する。
ホストごとの`SINCRO_LOG_HOST`は管理者が一意に設定する。ホスト間で時刻を同期し、発生時刻と収集時刻を区別する。

Vector 0.63.0の`fluent`ソース（TCP 24224、ホスト公開は`127.0.0.1:${SINCRO_LOG_COLLECTOR_PORT:-24224}`に限定）が、Dockerの`fluentd`ログドライバーからプロジェクト・サービスラベル付きの標準出力・標準エラーを受け取る。ホストのjournalには依存しない。
RTC、フロントCaddy、音声処理、AgentServer、llama-server、VOICEVOX、Redis、SeaweedFS、Consul、bandog、VictoriaLogs、`log-observer`、`log-router`、各登録コンテナ、初期化コンテナ（`network_mode: none`を含む）をサービス名の除外なしで対象にする。
任意選択のMediaMTXも同じプロジェクトなら対象である。
Vector自身は循環と起動時相互依存を避けるためDockerの`local`ログドライバー（`max-size=10m`、`max-file=3`）を使い、実行中の内部診断だけを`internal_logs`ソースから一度だけ回収する。`fluent`入力側で`service="vector"`を名乗る外部イベントは破棄する。Vector自身の任意本文・属性は捨て、`vector_runtime`の固定理由だけを残し、理由別に60秒あたり10件の頻度制限をかけて中央停止時のバッファ圧迫を防ぐ。

`configs/vector.toml`が正規化と送信の正本である。
JSONと構造付きテキストを展開し、認識不能な本文も保持する。複数行例外を別コンテナと連結しない。
本文に含まれるホスト・サービス・コンテナID・streamは収集側の値で上書きする。
`stderr`だけではerrorと判定せず、重大度不明なら`unknown`とする。
既知の認証属性（`api_key` / `apikey` を含む）、要求全体・ヘッダーを除去し、Bearer値を伏せる。任意の文章中に混入した秘密を完全に識別する仕組みではないため、出力元の認証・本文制御が必要である。
0.60.0以降は環境変数展開が既定で無効のため、固定設定のプロジェクト条件を展開するフラグを明示する。
Vectorへ認証情報や業務サービスの環境変数を渡さない。

### 死活確認の集約

VectorはDockerのサービス名とクエリを含む要求先を照合する。フロントエンドは `sincro-frontend` の `GET /api/v1/Frontend/statuses` が対象である。
中央では `event=health_probe`、`probe_target=Frontend`、`container_id` で検索する。非2xxは `outcome=failure`、復旧は `recovered`、直前の状態が不明な最初の成功は `unknown` とし、各応答の `http_status` を残す。状態は収集再開時と1時間の無通信で失効する。
連続した成功は収集側の時計で5分ごとに `outcome=summary` として送る。`success_count` は個別記録を除いた件数、`period_start` と `period_end` は最初と最後の原本の発生時刻である。要求属性は要約へ渡さない。再送により同じ原本が複数回計上される場合がある。HTTP 400など再試行できない拒否は破棄として監視する。

### Consul経由の投入

Vectorは内部の`http://log-router:8080/insert/jsonline`へJSONLを送り、時刻・本文・ストリームのクエリ引数を保持する。
Caddy 2.11.9の`dynamic a`が`consul-agent:8600`へ明示的に問い合わせ、`SincroLogs.service.consul`のIPv4を9428へ転送する。
再解決は5秒、中央不在・critical・DNS不通・接続失敗は5xxで返す。Caddy独自の再試行は加えず、VectorのHTTP再試行に任せる。
検索APIなど投入以外のパスは404となり、転送口をホストへ公開しない。
`/health`はCaddy自身の生存だけを示し、中央到達性を保証しない。

`consul-logging-registrar`は共有 `consul-agent`（ノード名 `agent-<SINCRO_LOG_HOST>`、LAN gossip TCP/UDP 8311）へ `SincroLogCollector_<host>`、`SincroLogObserver_<host>`、`SincroLogRouter_<host>` を登録し、observerの8687 `/collector`・`/health` とrouterの8080 `/health` を10秒間隔・5秒時間切れで確認する。
全ホストの個別状態はConsulの`/v1/health/service/SincroLogCollector`と`SincroLogRouter`で確認する。
bandogのDNS確認は少なくとも1台の正常なサービスの存在を示すものであり、全インスタンスが正常であることは保証しない。

### 原本・バッファ・復旧

Vector以外の全ComposeサービスはDockerの`fluentd`ドライバーを使い、ホストのループバック`127.0.0.1:${SINCRO_LOG_COLLECTOR_PORT:-24224}`へ転送する。プロジェクト・サービスラベルはDockerの`labels`オプションでレコードへ付与する。`fluentd-async=true`、`fluentd-buffer-limit=4096`（コンテナあたり4,096件の有限メモリ上限）、`fluentd-retry-wait=1s`、`fluentd-sub-second-precision=true`、`fluentd-request-ack=true`に加え、`mode=non-blocking`、`max-buffer-size=4m`を指定し、収集先や中央の停止で本体の起動・標準出力を待たせない。Vector側は送信先のエンドツーエンドACK（`acknowledgements.enabled`）を無効にすることで、Fluent受信直後に即座にACKを返して5分間の死活確認集約（`reduce`）による滞留を防ぎつつ、Vector停止直後の切断ソケット検知と再送を有効に保つ。Docker Engineのデュアルロギングキャッシュにより、`docker compose logs`によるローカル確認も維持する。

これは旧`journald`ドライバーからの保存・収集方式の変更である。コンテナの再作成が必要で、旧ホストjournalに残った未配送ログは新入力へ自動移行しない。既存の中央保存（`victoria-logs-data`）と配送状態（`observer-data`）、送信待ち領域（`vector-data`）は保持したまま移行できる。

ホストのjournalやDockerソケットへ依存しない構成では、Sincromisorのサービスが出力するログの網羅性と保守性を両立するため、各境界の回収範囲と妥協点を以下のとおり明確化する。

| 境界                                               | 保持・回収と妥協点・限界                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| プロセスからDockerの非同期バッファ（4MiB＋4096件） | `mode=non-blocking`（4MiB）と`fluentd-buffer-limit=4096`（件数上限）が受信先の一時停止を吸収し、稼働中コンテナはVector復帰後に自動再送する。満杯時や受信先停止中に終了・削除された短命コンテナの未送信分はDocker側で破棄され、破棄数の公開指標がないため`loss_count=null`とする                                                                                   |
| 短命な初期化コンテナ（`restart: "no"`）            | Vector稼働中に完了した初期化コンテナ（`network_mode: none`を含む）は通常中央へ届くが、Dockerの非同期モード（`ForceStopAsyncSend`）では終了時に未送信の残余が破棄され得る。初回同時起動の競合やVector停止中に終了した場合も中央へ遡及回収しないが、`restart: "no"`のため`docker compose logs <サービス名>`でローカル確認できる（ドライバー書込失敗時の欠落を除く） |
| Vector自身（`local`＋`internal_logs`）             | 稼働中の診断は`internal_logs`経由で中央へ届き、起動スクリプトが`/proc/self/mountinfo`から取得した64文字コンテナID（取得不能時はコンテナのホスト名）を付与する。起動前の致命エラーや設定不備は`local`ドライバー原本へ残り、`docker compose logs vector`で確認する                                                                                                  |
| Vectorの送信待ち（`vector-data`ディスクバッファ）  | 通常ログ・死活確認ログともに約256MiBのディスクバッファへ永続化する。中央停止やVector再作成をまたいで受理済みログを保持・再配送する。満杯時は入力を待たせる。強制終了（`SIGKILL`）時に未確定の5分集計中ウィンドウは失われ得る（通常停止は60秒以内に確定）                                                                                                          |
| 中央受理                                           | ディスクバッファから中央へ再送する。応答前に停止すると重複し得る。厳密に一度だけの保存や別ホストへの複製は保証しない                                                                                                                                                                                                                                              |

短時間コンテナの起動順を特別扱いせず、業務サービスや初期化コンテナに`vector`への`depends_on`を付けない。Vectorの終了待機60秒に対しComposeは70秒待つ。コンテナ再作成によるID変更を本文の連番と混同しない。

`log-observer`は通常ログと死活確認の各送信先の送信成功累計、送信エラー、破棄累計、バッファ件数・容量を`http://vector:9598/metrics`から読み、`logging_delivery`として記録する。判定と累計保存は5秒ごとに行い、初回・状態変化を即時に、平常時は5分ごとに出力する。`outcome=summary` の `sent_count` は両送信先の期間内の配送件数で、死活確認用の個別指標には `probe_` が付く。`observer_query` は `status=critical` で `level=error`、復旧時は `status=passing` で `level=info` を記録する。`last_success_observed_at`は成功累計の増加を観測した時刻であり、中央の厳密な受理時刻ではない。`observer-data`に前回観測と累計を保存し、収集不在・再作成の区間を`logging_loss_unknown` / `logging_recovery`へ残す（件数は推測せず`loss_count=null`）。

送信再試行中の滞留、観測不能、破棄をConsulの収集・observerチェックへ反映する。再試行は送信先別にエラー累計が増えてから同じ送信先で受理または破棄が増えるまで追跡する。通常ログはバッファに未送信分がある間、死活確認は再試行中を異常とする。復旧後のバッファ待ちだけでは異常に戻さない。破棄の増分は`logging_discarded`に残る。現在の収集・配送が復旧すれば自動で正常（passing）へ戻り、過去の欠落記録や旧`vector-data/journal-gap.json`の残存によって異常状態を継続させない。中央に保存された過去の欠落履歴は保持する。

移行と復旧操作は[ログ回収・バックアップガイド](../../guides/logging-backup.md#停止中のログを回収する)を参照する。ボリューム消失は未配送バッファの欠落につながる。

Vectorはホストのjournal・Dockerソケット・ホストファイルシステムへの権限を持たない。observerは共有状態ファイルとVectorの配送指標だけを読む。監視API・指標・Docker APIはホストへ追加公開せず、Fluentd受信口もホストのループバック`127.0.0.1`に限定する。

| 経路                   | 回収・検知の責任                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| サーバー・補助コンテナ | 出力元が本文を制御し、Dockerの`fluentd`ドライバーが非同期転送＋ローカルキャッシュを保持、Vectorがディスクバッファへ永続化して配送、observerが不在・滞留・破棄を検知 |
| ホスト障害             | ホスト・kernel・systemd・Docker daemonのログ収集や診断変換は対象外。物理故障やDockerデーモン停止中の未転送ログは保証できない                                        |
| ブラウザー未送信       | 端末の有限キューと再試行・破棄数が責任範囲。RTC受理前のタブ終了・端末消失はサーバーから回収できない                                                                 |
| 中央保存               | 管理者が整合バックアップと別ホスト保管を行う。バックアップ後の受理済み区間は中央故障で失われ得る。Vectorバッファは中央バックアップではない                          |

バックアップと隔離復元の手順は[ログ回収・バックアップガイド](../../guides/logging-backup.md#バックアップを取得する)を参照する。

### 収集の確認

ログ監視のGo単体テストはリポジトリルートで `(cd Docker/logging/observer && go test ./...)` を実行する。監視ツールは独立したGoモジュールとしてDockerfileと同じソースからビルドする。
ログ関連のCompose構成検査は `npm run test:infra:compose`、実コンテナを使う結合テストは `npm run test:infra:integration` に含まれる。各テストの前提条件は [確認コマンド](../../../tasks/README.md#確認コマンド) を参照する。

`vector test`で`configs/vector.toml`と`configs/vector-tests.toml`を読み、Fluent入力のプロジェクト選別・`vector`偽装拒否・`vector_runtime`変換・識別子偽装防止・秘密属性除去を確認する。
`node --test scripts/tests/integration/log-collector.test.mjs`はテスト用ログだけの隔離Composeを使い、ホストjournalなしで受信先停止中の起動、短命初期化コンテナ、Vector自身ログ、中央・Vector停止復旧、旧`journal-gap.json`残存時の自動復旧を確認する。
`node --test scripts/tests/integration/log-diagnostics.test.mjs`はGoのテスト用WebSocketサーバーとPythonのテスト用HTTP合成・配送失敗サーバーから本番JSONLを生成し、同じFluent入力・Vector設定・VictoriaLogs検索へ通す。本文無効で切断原因、再接続、未受信・破棄件数、合成後の配送失敗を確認する。保存は専用tmpfsで、既存のサービス・ボリュームを変更しない。複数ホスト間の到達や実GPU推論はこの試験の対象外。

2026-12-21に[Docker fluentdドライバー](https://docs.docker.com/engine/logging/drivers/fluentd/)、[デュアルロギングと非同期設定](https://docs.docker.com/engine/logging/configure/)、[Vector Fluentソース](https://vector.dev/docs/reference/configuration/sources/fluent/)、[Vector internal_logsソース](https://vector.dev/docs/reference/configuration/sources/internal_logs/)、[Vector HTTP送信](https://vector.dev/docs/reference/configuration/sinks/http/)を確認した。

## PythonのJSONL出力

Uvicornのアクセス記録は各プロセスで一度だけ分類する。SpeechExtractor、SpeechRecognizer、SpeechRecognizerCPU、TextProcessor、VoiceSynthesizer、SpeechTranslator、JapaneseAnalyzer は自サービスの `GET /api/v1/<サービス名>/statuses` の2xxを数える。5分経過後の最初の成功、または障害の直前に `event=health_probe`、`outcome=summary`、`probe_target`、`period_start`、`period_end`、`success_count` を出力する。プロセス終了時の未出力分は失効する。
死活確認の失敗・復旧は `outcome=failure` / `recovered`、他の要求の非2xxは `event=http_request_failed` と `http_status` で検索する。未知の雛形は `library_log` として扱い、いずれもクライアントやURL、元の引数は出力しない。

4サービスは標準`logging`の共通設定を使い、Uvicornの既定設定による上書きを止める。
通常ログも例外も物理的に1行とし、`timestamp`、`level`、`logger`、`event`、`message`を保持する。
辞書メッセージと`extra`の属性はJSONの項目になる。未対応のオブジェクトは型名だけにし、モデル全体の暗黙の文字列化をしない。
例外は型とスタックのファイル名・行番号・関数名だけを残し、例外値・ソース行・ローカル変数を出さない。
第三者ロガー（NeMo、Uvicorn、HTTPクライアントなど）は要求URLや本文の混入を避けるため、本文を固定文へ置き換え、ロガー名・レベル・発生関数・行番号を残す。Uvicorn/websocketsの既知loggerと固定雛形が一致する接続異常だけに`operation`と例外由来の`reason`を付ける。例外連鎖は最大4段、各段の位置は最大32フレームとし、引数・値・ソースは出さない。INFO設定で出ないkeepaliveの内部DEBUGログは収集せず、接続境界で取得できた切断情報を使う。
起動時に既存ハンドラーを共通出力へ集約し、Python警告も同じ経路へ送る。

`recognition_result`、`conversation_input`、`conversation_fragment`、`conversation_final`だけが対話本文の`text`を持つ。
`session_id`、`speech_id`、`sequence_id`と`confirmed`で途中・確定を区別する。入力は新規要求だけを記録し、累積履歴を再出力しない。
応答はWebSocket送信成功後に記録し、取消・生成／送信失敗は最終結果として扱わない。
本文が無効でも`recognition_processing`、`conversation_processing`の処理時間・結果は残る。

`recognition_discarded` はRTCが無効な確定認識を会話処理から除外したことを示す。`session_id`、`speech_id`、`sequence_id`、`generation`、`reason="empty_transcript"` を記録し、認識本文を含めない。
`conversation_input_rejected` は文章処理が同じ有効性条件に違反する要求を拒否したことを示す。`session_id`、`speech_id`、`sequence_id`、`attempt_id`、`confirmed`、`reason="empty_transcript"` を記録する。

`speech_endpoint` の `silence_samples` は最終発話位置から確定までの無音サンプル数、`silence_ms` は16kHzで換算したミリ秒である。`turn_inference_ms` は待ち行列を含む推論所要時間、`alignment_wait_ms` は推論完了から端数検証を経て確定するまでの経過時間（いずれもミリ秒）を表す。`model_complete` と `inference_failed` で推論を採用した場合に記録し、`silence_limit` では両項目を `null` とする。

`speech_endpoint` の `vad_speech_samples` は成立した開始候補と発話中のVAD陽性フレームの合計標本数であり、`vad_max_probability` はその最大発話確率である。`vad_pcm_rms` と `vad_pcm_peak` は同じフレームのPCM二乗平均平方根と最大絶対振幅（int16の標本値単位）を表す。先行音声・無音フレーム・不成立の開始候補は集計対象外とする。

`agent_stream` と `conversation_processing` の `ttft_ms` は、それぞれHTTP要求開始とワーカー処理開始から最初の非空の応答断片（Mastraの `text-delta`、workerの `choices[0].delta.content`）受信までのミリ秒を表す。空応答、失敗、取消などで未到達の場合は `null` とし、到達後の失敗・取消では計測済みの値を保持する。`worker` バックエンドでも計測し、LLMを使わないPoke処理では `null` とする。既存の `response_time`（最初の応答送信完了までの秒数）、`query_time`（処理全体の秒数）と区別して記録する。
Pokeとチャットバックエンドは共通のテキスト処理ワーカー境界を通る。NeMo補正の詳細追跡は機能用保存にのみ渡す。

**破壊的変更**: Pythonの標準出力と`--log-file`は従来のテキストからJSONLへ変わる。
ファイルは指定時だけ作成し、既存の10 MiB・100世代のローテーションを維持する。
設定を繰り返してもハンドラーを共有したり重複させたりしない。設定変更はコンテナの再作成で反映する。

4つのPython音声サービスは接続入口で`websocket_started`と`websocket_finished`を記録する。`connection_id`は接続内だけの識別子で通信には追加せず、受信済みの会話・発話・系列IDだけを付ける。終了は`normal` / `cancelled` / `failed`、失敗操作は受信・復号・処理・送信で区別する。取得した切断コードと既知理由だけを記録し、並行処理の最初の原因を後始末取消で上書きしない。解放時の二次例外は`websocket_cleanup_failed`へ分離する。正常切断は進行中の全要求の完了を保証しない。

## RTC・AgentServer・LLM

逐次合成要求の初回有効音声フレームをトラックへ正常に書き出した直後に、`event=outbound_first_audio_sent`（info）を要求ごとに1回記録する。
`session_id`、`speech_id`、`request_id`、`generation`で要求を識別する。
経過時間は先頭データ区間（`sequence=0`）の受理を基準に単調時計で計測し、ミリ秒で記録する。

- `buffer_ready_ms` は300msのPCM蓄積または短音声の正常終端までの時間。
- `queue_wait_ms` は先行発話の完了・除去によりキュー先頭になるまでの時間。受理時に先頭なら0となる。
- `first_rtp_ms` は最初の有効音声20msフレームのトラックへの書き込み成功までの時間。

バッファ待ちとキュー待ちは重複し得る。無音、エコー、完成音声再生、再生前の破棄、空PCMの終端、符号化・テロップ投入・書き込み失敗では出力しない。
本文、音声、モーラ内容は記録しない。

RTCの接続試行の失敗は `event=pipeline_connect_failed`（warn）、最終結果は `event=pipeline_connect_result`（failedはerror、success / cancelledはinfo）、稼働中の中断は `event=pipeline_interrupted`（warn）で検索する。以前のログを含めるときは中央の `_msg` を同じ名前で検索する。試行・最終結果には同名の `stage` も残る。

RTCは標準`slog.JSONHandler`を使い、時刻・レベル・本文キーを出力元で共通名へ揃える。
`session_id`、`stage`、`reason`などの既存属性を維持する。
再初期化ログは最初に受理した終了イベントの`operation`（`read` / `write` / `decode`）、`reason`、`exception_type`を保持する。受信した終了コードだけを`close_code`へ残し、`close_reason`は採用版websocketsの固定理由`keepalive_ping_timeout`または`unknown`とする。終了コード1000も未完了要求の成功とは扱わない。
再初期化ログの通信相手は`peer`、`service`は中央収集が付けるCompose上の出力元とする。既存検索で切断元を指定していた`service`は`peer`へ変更する。通常ログは標準出力、起動失敗は標準エラーのJSONLへ出す。
起動前の引数解析も直接のusage出力を止め、設定値を含み得る例外全文は出さず、`startup_failed`と例外型を残す。
回復したclient worker・Coordinator worker/callback・Session worker/callbackのpanicは、同じgoroutineで取得した最大32件の`panic_frames`（関数名・ファイル名・行番号）を保持する。clientの終端イベントから再初期化ログへも引き継ぐ。panic値・引数・絶対パス・スタック原文は出力しない。
Pionなど第三者の非JSON行はVectorが原本の文字列を取り込む。

AgentServerは導入済みMastraのPinoロガーを直接依存として宣言し、整形表示を無効にする。
`timestamp`・`level`・`message`への対応付けは出力元で行い、Pinoの数値`time`は補助項目として残る。
任意の要求・ヘッダー・例外・動的メッセージは出さず、固定メッセージと選別した診断属性を使う。
対話設定は厳密に検証し、無効時は`text`を出力しない。本文の主記録元はTextProcessorとし、AgentServerに重複した本文イベントは追加しない。
AgentServerの失敗は最大4段の`cause`から既知原因を選び、認識した`exception_type`、既知の`error_code`、整数100〜599の`http_status`を添える。未知の型・コードは`unknown`とし、親・子ロガーとlibSQL内部ログでも同じ値の選別を行う。要求を終えるLLM・MCPツール・保存の失敗はerror、会話を継続できるMCP発見失敗はwarn、取消と成功はinfoとする。再試行と外部へ返す例外の契約は変えない。

子ロガーでも同じ属性選別を適用する。配布用の起動スクリプト`start.mjs`は設定失敗もJSONLへ変換する。

TextProcessorが送る`memory.thread = sincromisor:<session_id>`を、認証済みAgent API要求の処理開始・引渡しへ対応付ける。
`agent_request_dispatched`はHTTPのSSE応答を渡した時点であり、生成の正常完了を意味しない。発話ID・シーケンスIDはAgentServerで作らない。
Studioの任意thread名は会話IDへ推測変換しない。MCPは接続開始・結果とツール開始・結果・所要時間を、設定上のサーバーIDとツール名だけで記録する。
未設定は`mcp_inactive`、失敗は`outcome=failed`とし、ツール入出力・認証・相手先URLを記録しない。
家族キャラクターは同期注入の `family_memory_inject`（`speaker_id`、`injected_count`、`estimated_tokens`、`outcome`、`duration_ms`）、確定発話の追記の `family_memory_queue`（`session_id`、`thread_id`、`speaker_id`、`outcome`、`duration_ms`）、管理APIの `family_memory_admin`（`actor_user_id`、`action`、`target_kind`、検証済み `target_id`、`outcome`、`status_code`、`duration_ms`）を記録する。失敗時は原因分類を含める。
家族キャラクター記憶の非同期統合ワーカーは `event=family_memory_consolidate` として固定メッセージと処理件数（`processed_count`・`added_count`・`updated_count`・`deleted_count`・`retry_count`）、専用LLM利用有無（`uses_dedicated_llm`）、成否・スキップ理由（`outcome`・`reason`）、`duration_ms` だけを出力し、記憶本文・会話本文・APIキー・接続先URLを記録しない。

固定llama-serverの[公式ログ設定](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)を起動ラッパーへ渡す。
対話設定が有効なら`--log-jsonl --log-verbosity 3`、無効なら`--log-disable`を使う。
無効時は推論内部の詳細診断も失われるため、Dockerの状態・healthcheckとAgentServerの要求結果を使う。
共通ロガーより前のGPU等の短い起動警告は残る。テスト用本文の実推論で標準出力・標準エラーの非記録を確認する。
llamaのJSONLの`time`は経過時間なので、中央の発生時刻にはDockerの記録時刻を使う。

**破壊的変更**: RTCとAgentServerの運用ログをテキストからJSONLへ変更する。RTC・Mastra APIや会話履歴の契約は変更しない。

`pipeline_connect_failed`は`peer`、`connect_stage`（`resolve` / `dial` / `initialize` / `activate`）、安全な原因、`session_id`、`generation`、1起点の`attempt`、実際の`retry_delay_ms`を記録する。`pipeline_connect_result`は成功・失敗・取消、試行数と`duration_ms`を残し、`initial`で初回と再接続を区別する。公開前に終了イベントを受けた場合は後続の取消よりその最初の原因を優先する。

内部処理の再初期化は`cause=runtime_error`を維持し、`operation`で検証・次段送信・文字出力・音声出力を区別する。`reason`は`invalid_data` / `write_failed` / `backpressure_timeout`、`peer`は失敗した段階の相手とし、保持中の発話IDを添える。認識器への送信失敗を抽出器の失敗とせず、通常取消は新しい障害に数えない。

再初期化の`pipeline_interrupted`は旧世代の処理終了を待って、`synthesis_sent`（TTS送信成功）、`synthesis_received`（現世代での合成結果受理）、`synthesis_unreceived`（差分、下限0）を一度記録する。送信失敗で配送が不確かな要求は成功数へ含めない。`discarded_text`と`discarded_audio`は世代更新時に内部出力キューから実際に取り除いた数であり、消費済み出力・旧世代の遅着とは区別する。件数は世代ごとに初期化し、結果未受信をブラウザーの再生欠落数と解釈しない。

音声入出力の失敗は`operation`で`read_rtp`、`decode_opus`、`submit_pcm`、`encode_opus`、`write_rtp`、`read_rtcp`を区別し、`session_id`、安全な`exception_type`と固定分類の`reason`を記録する。出力枠が発話を保持するときだけ`speech_id`を付け、無音・入力枠へ推測のIDを付けない。合成音声の復号失敗は受信済みの`generation`も記録する。エラー原文や音声・SDP・候補アドレスは記録しない。入力EOF・取消と既存のセッション終了理由は変更しない。

`sincro-rtc`のPasskey認証・ユーザー管理およびホストCLI操作は`event=auth_event`として`action`（`register` / `login` / `logout` / `logout_all` / `profile_update` / `invite_preview` / `invite_create` / `invite_revoke` / `role_change` / `passkey_revoke` / `bootstrap_create` / `recovery_create` / `list_users` / `session_revoke` / `session_cleanup`）、`outcome`（`success` / `failed`）、`actor_user_id`、`target_user_id`、`status_code`を記録する。セッションCookie、招待・ブートストラップ・復旧の生トークン、WebAuthnチャレンジ、公開鍵生バイト列はログへ一切出力しない。起動・CLI失敗時は生の引数・URL・トークンを出さず、`reason`・`flag`・`detail_code`・`error_type`（CLI失敗時は安全な固定`hint`を含む）だけを標準エラーのJSONLへ出力する。

## 音声生成

`SINCRO_LOG_SYNTHESIS_ENABLED`は対話設定と独立し、VoiceSynthesizerとVectorの再作成で反映する。
有効時は`synthesis_request`と`synthesis_result`へ読み上げ本文、スタイルID、音声形式、実際の生成条件、取得元（`generated` / `redis` / `s3`）、所要時間を記録する。
結果の生成条件はキャッシュにも保存されたクエリから取り出す。音声本体・モーラ本文・カナはログへ複製しない。
処理境界で保持する会話・発話・シーケンスIDを付けるが、MessagePackとキャッシュキーは変更しない。
本文設定によらず`synthesis_processing`で開始と成功・失敗を記録し、結果へ取得元と`duration_ms`を付ける。`synthesis_operation`は`audio_query`、`synthesis`（WAVと時刻の整形を含む）、`encode`の結果と所要時間を残す。`voice_cache_operation`の所要時間は読取（復号を含む）または書込全体を表す。失敗は例外型と取得できるHTTP状態を使い、要求URL・理由句・例外本文を出さない。

合成ワーカーの`synthesis_received`、`synthesis_generated`、`synthesis_delivery`は、接続IDと接続内の`request_number`、保持する会話・系列・発話IDで照合する。連番は他プロセスと共有せず、音声の通信形式へ追加しない。配送結果は`operation=process/send`と`outcome=success/failed/cancelled`を持つ。生成中に取り消された場合も同期処理を回収し、生成できた結果は生成完了として残すが送信しない。送信成功は`send_bytes`の完了を表し、RTCの受信やブラウザーの再生完了を保証しない。本文設定によらず記録する。

逐次配信の `synthesis_delivery` と `synthesis_processing` の終了結果には、取得元 `cache`（`generated`、`redis`、`s3`）と、要求受理から先頭データ区間（`sequence=0`、`final=false`）のWebSocket送信完了までのミリ秒 `ttfa_ms` を記録する。先頭データ送信完了前の失敗・取消では `null`、送信完了後の失敗・取消では計測済みの値を保持する。本文ログ設定によらず記録する。

Dockerサービス `sincro-voicevox` のクエリなしの `GET /version` は両設定で `event=health_probe`、`probe_target=VOICEVOX` として記録する。正常件数と期間、異常・復旧・状態不明の個別応答は[死活確認の集約](#死活確認の集約)と同じである。通常の合成要求や解析不能な行は詳細記録設定に従う。

固定VOICEVOX ENGINE 0.26.2にはアクセスログの本文だけを止める起動設定がない。
登録スクリプトのJSONは両設定で `service_registration` として残す。固定の段階と結果に対応する終了コード、または成功件数と期間（Unix秒）だけを検証して引き継ぐ。未知の組み合わせは `voicevox_diagnostic` とする。
無効時はVectorが死活確認・登録結果以外の`sincro-voicevox`のイベント全体を共通メタデータと固定メッセージへ置換し、認識できるアクセス行からHTTPメソッドと状態だけを残す。
URLエンコード本文も任意の別属性も中央へ残さない。代わりにエンジン内部の詳細診断も失われる。
Dockerのローカルキャッシュ原本には要求URLが残り、ローカルログのローテーションやコンテナ削除まで管理者が読める。設定は既存原本・中央保存・Redis/S3キャッシュを削除しない。

## コンテナ状態とチェック診断

標準の各プロファイルは`log-observer`も起動する。補助処理は5秒ごとに、Vectorが`vector-data`へ原子的に書く収集状態とVectorの配送指標を確認する。Dockerソケット、Docker API、ConsulのチェックAPIには接続しない。`docker_lifecycle`、`docker_health`、`docker_health_query_failed`、`consul_check`は中央ログに生成しない破壊的変更であり、コンテナとConsulサービスの状態は各サービスのhealthcheckとConsul自身で確認する。

Vectorは起動ごとにUUIDの`start_id`、確認時刻、正常性、固定理由だけを状態ファイルへ書く。起動直後は前回の正常結果を無効にし、healthcheckがHTTP API（8686）とFluent TCP受信口（24224）を確認するまで正常にしない。healthcheckは10秒周期・12秒時間切れとし、内側のGNU `timeout`が10秒でTERM、さらに1秒後にKILLを送る。`log-observer`は10秒の実行周期と確認処理の遅延、5秒の観測周期を考慮して45秒で状態を失効させる。欠落・不正・期限切れ・未来時刻・異常状態を収集異常とし、配送指標の取得後に同じ`start_id`を再確認する。確認中の再作成で旧状態と新しい累計を混同しないためである。

配送の成功、滞留、破棄、不明区間は継続して記録する。再起動時は配送累計を再初期化し、旧`observer-data`の起動識別子が新しいUUIDと一致しない場合は安全側で不明区間として扱う。収集状態または配送が異常なら8687の`/collector`と`/health`は503となり、`SincroLogCollector_<host>`と`SincroLogObserver_<host>`のConsulチェックがcriticalになる。復旧後は自動でpassingへ戻り、過去の欠落記録や旧`journal-gap.json`の残存でcriticalを維持しない。業務サービスはログ基盤の状態を起動条件にしない。

bandogは選択した認識器・会話バックエンドに応じた必須DNS判定と`/services.status`を維持し、ログ基盤に`SincroLogObserver`を加える。
初回とサービスごとの異常・復旧だけを`bandog_dns`へ出し、同じ状態は再出力しない。
`target_service`は監視先であり、ログの`host`はbandogの実行ホストである。DNSから監視先の配置ホストを推測しない。
各ホストの収集インスタンスの状態はConsulの実際のチェック記録で確認する。

Consulの同一状態の出力更新の遅延は[公式実装のCheckUpdateInterval](https://github.com/hashicorp/consul/blob/main/agent/config/runtime.go)と[agentチェックAPI](https://developer.hashicorp.com/consul/api-docs/agent/check)を確認した。

## ブラウザー診断

ブラウザーは同一オリジンのCaddy → Consulで探索するRTCへ診断を送り、RTCのJSONLを通常のVector経路で収集する。
管理者トークン、中央保存やVectorのURLを端末へ渡さない。追加の保存DB・受信サービス・公開ポートはない。
`source=browser`とタブ限りの`client_id`、端末の`client_time`、RTCの`received_at`を区別し、収集側の`host`は受信サーバーのホストを表す。
会話IDがない起動前の失敗も検索できる。任意本文や端末申告のhost/serviceは受け付けない。
シグナリング診断だけに`operation`（`initial-offer` / `update-offer` / `candidate`）と取得済みの`http_status`を追加する。HTTP実行ごとの失敗を記録し、更新Offer・Candidateの404/410による復旧でも保持する。**破壊的変更**: 新フロントの追加項目を旧Goは拒否するため同時更新する。新Goは既存形式も受理する。

ICE失敗時の`rtc`診断には固定8項目だけの`ice_summary`を付ける。状態、候補種別、ペア件数、取得済みRTTを使い、選択ペアがなければ関連値を省略する。非同期取得の開始時の会話IDを保持する。任意statsや端末アドレスは含めない。**破壊的変更**として新フロントとGoを同時更新する。

有限キュー・再試行・端末喪失の限界は[共通枠組み](../frontend/app-shell.md#ブラウザーの障害診断)、受付上限は[RTC契約](../contracts/frontend-rtc.md#ブラウザー診断の受付)を参照する。

## 内部処理の失敗診断

内容記録の有効・無効にかかわらず、コマンド・HTTP/SSE・保存・LLM/MCP・Consul登録の境界で操作、相手、結果と取得できるIDを記録する。例外の値ではなく型・既知コードを有限の `reason`へ変換する。音声変換のstderrは先頭64 KiBから既知原因語だけを採用し、原文や音声は中央へ送らない。未知原因は `failed` / `output_redacted`とし、推測で本文を採用しない。
Pythonの共通分類は常に`exception_type`を残す。requestsの接続・読取待ちは`reason=timeout`と`timeout_phase=connect/read`で区別し、HTTP状態と許可したS3の`error_code`だけを補助属性にする。

`recognition_execution`は認識要求の待機時間・実行時間と実行レーン（`execution_lane=primary` / `cpu_partial` / `primary_preconfirm`）、および確定時再利用の診断（`confirmed_reuse=none` / `reused` / `reused_redecode` / `trimmed`、`preconfirmed`、`trimmed_samples`）を記録する。音声や認識本文は含めない。

認識のローカル/S3保存は `recognition_storage`で書込成功・拒否・接続失敗を記録する。ファイル名やS3キーを複製せず、従来の保存形式と失敗時の処理を維持する。Pythonのサービス発見は登録開始・成功・失敗、正常候補なしとConsul接続不能を分け、再試行を継続する。

初期化シェルは秘密の読取・検証・保存権限、モデルの存在・取得・検証、S3の署名確認、Consul登録と子プロセス終了の段階・終了コードを固定JSONへ出す。weed shellの出力は引き続き捨て、署名付き要求と不正キー拒否で起動を判定する。秘密ファイルが空の場合も利用サービスを起動しない。短命コンテナの過去ログ回収は配送・復旧の責務とする。

## Fluentd受信と収集確認

Vectorはホストのjournal（`/var/log/journal`、`/run/log/journal`）、Dockerソケット、ホストのルートディレクトリ、特権モードを使用しない。ホストのループバック`127.0.0.1:${SINCRO_LOG_COLLECTOR_PORT:-24224}`だけでFluent Forward（TCP 24224）を待ち受け、同一ホストのDockerデーモンから各Composeサービスのログを受信する。既定ポート24224が他サービスと競合する場合だけ`env/advanced.env`の`SINCRO_LOG_COLLECTOR_PORT`を変更し、全サービスを再作成する。

収集イメージは公式の`timberio/vector:0.63.0-debian`をそのまま基底にする。ホストOSの`systemd`や`journalctl`の版、journalの保存方式・保持期間・読取権限に依存しない。

Vectorのhealthcheckは`Docker/logging/check-vector.sh`を使い、Vector HTTP API（`127.0.0.1:8686/health`）のHTTP 200応答と、Fluent TCP受信口（`127.0.0.1:24224`）への接続受付をBashの`/dev/tcp`で直接確認する。ログ本文や秘密情報をhealthcheck出力・状態ファイルへ流さず、`vector_unavailable` / `fluent_input_unavailable` / `state_invalid` / `available`の固定語彙だけを`/var/lib/vector/collector-health.json`へ原子的に記録する。外側のGNU `timeout --kill-after=1s 10`で実行時間を制限し、TERMを受けたシェルは前景処理の終了を待つ。Vectorサービスは`init: true`で動かし、時間切れで孤児化した子プロセスを回収する。

`vector`コンテナ自身は`local`ドライバーを使い、Fluent送信先へ循環させない。`container_fluent`変換は`com.docker.compose.project == SINCRO_LOG_PROJECT`、空でない`com.docker.compose.service`と`container_id`を検証し、外部入力による`service="vector"`の偽装も破棄する。なおホスト公開はループバックに限定する一方、コンテナ内は`0.0.0.0:24224`で待ち受けるため、同一`sincromisor-net`内のコンテナからは`vector:24224`へ直接到達できる。Composeラベルの検証は送信元の暗号学的認証ではない。確認手順は[中央ログが途切れたとき](../../guides/logging-troubleshooting.md#中央ログが途切れたとき)を参照する。

2026-10-28に[Docker Composeのinit仕様](https://docs.docker.com/reference/compose-file/services/#init)のプロセス回収を確認し、2026-12-21にDocker 29.10.2の`fluentd`ドライバーとVector 0.63.0の`fluent` / `internal_logs`ソースの動作を隔離環境で確認した。

## 参照

2026-09-22に公式の[起動手順](https://docs.victoriametrics.com/victorialogs/quickstart/)、
[保持期間と保存](https://docs.victoriametrics.com/victorialogs/#retention)、
[VectorのJSONL投入](https://docs.victoriametrics.com/victorialogs/data-ingestion/vector/)を確認した。

## Goパイプラインの探索診断

代替接続先の選択は`service_discovery`へ記録し、`peer`を接続対象、`discovery_source=consul`を探索元とする。`reason`は`consul_disabled` / `no_healthy_instance`に加え、`timeout` / `connection_failed` / `http_failure` / `invalid_response`を区別する。応答時だけ`http_status`を付け、`duration_ms`に探索時間を残す。URL・本文・候補アドレスは記録しない。既存の`request_failed`検索はこれらの原因分類へ変更する。

## 発話取消の観測

調停器は `utterance_cancel_requested`（セッション、世代、発話、試行、理由）と `utterance_cancel_stale_dropped`（セッション、サービス、発話、試行、件数）を記録する。本文・音声は含めない。意図的な取消の `conversation_processing`、`synthesis_processing`、`synthesis_delivery`、`synthesis_operation` はINFOの `outcome="cancelled"` とする。再生中止理由に `cancelled` を追加し、取消終端も合成受信件数に含める。

Barge-in により進行中の応答を割り込み停止したときは、RTCセッションが `barge_in_triggered`（`session_id`, `trigger_speech_id`, `cancelled_speech_ids`, `reason`［`partial_transcript` / `confirmed_transcript`］, `count`）を INFO で記録する。本文・音声は含めず、誤割り込み頻度の観測に用いる。

## 投機的LLM生成の観測

投機的LLM生成のヒット率と無駄打ちコストを観測するため、Go調停器が本文・音声を含まない次の 4 イベントを INFO で記録する。

- `preemptive_llm_started`（`session_id`, `generation`, `speech_id`, `attempt_id`, `count`, `active_speculative`）
- `preemptive_llm_adopted`（`session_id`, `generation`, `speech_id`, `attempt_id`, `buffered_chunks`, `completed_before_confirm`, `count`）
- `preemptive_llm_discarded`（`session_id`, `generation`, `speech_id`, `attempt_id`, `reason`［`speech_continued` / `text_mismatch` / `failed` / `timeout` / `barge_in` / `reset`］, `count`）
- `preemptive_llm_skipped`（`session_id`, `generation`, `speech_id`, `reason`［`already_attempted` / `confirmed_active` / `cooldown` / `concurrency_limit`］, `count`）

`TextProcessor` の `conversation_processing`・`agent_stream` には `speculative` 真偽値を付与し、AgentServer への commit / discard 制御結果は `agent_speculative_control`（`backend`, `action`, `session_id`, `outcome`, `committed`, `discarded`, `duration_ms`）で記録する。
