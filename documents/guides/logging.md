# ログの検索と保存

## 目的と前提

サーバーを管理する人が、会話の不調を調べ、必要な記録を保存するためのガイドである。
通常の `full,chat` 構成では、同じComposeプロジェクトのコンテナが標準出力・標準エラーに書いたログを自動で収集する。ホストOSやDockerデーモンの監視は対象外である。
以下のComposeコマンドは、対象サーバーのリポジトリルートで実行する。
分散配置では、そのホストで使っている `.env`・`env/`・Composeファイル・プロファイルを維持する。
設定の定義は [認証・ログ設定例](../../examples/env/auth-logging.env)、[詳細設定例](../../examples/env/advanced.env)、[ログ配置](../../compose/logging.yml)、収集の仕組みは [ログ基盤設計](../design/infrastructure/logging.md) を参照する。

## 検索画面を開く

中央ログを動かすPCのブラウザーで [ログ検索画面](http://127.0.0.1:9428/select/vmui/) を開く。
既定の公開先はそのPC自身だけである。別PCで `localhost` や `127.0.0.1` を開いても中央ログには接続できない。
一般利用者向けの画面公開に合わせて、この管理画面を外部へ公開しない。

検索欄に次のLogsQLを入力して実行する。期間はまず直近1時間とし、見つからなければ広げる。
画面側でも期間を指定する場合は、調べたい時刻を含める。

| 調べたいこと        | 検索例                                                                        |
| ------------------- | ----------------------------------------------------------------------------- |
| 直近1時間           | `_time:1h`                                                                    |
| 音声認識            | `_time:1h service:="speech-recognizer"`                                       |
| エラー              | `_time:1h level:="error"`                                                     |
| 特定の会話          | `_time:1h session_id:="example-session"`                                      |
| 同じ会話のRTCエラー | `_time:1h service:="sincro-rtc" level:="error" session_id:="example-session"` |

`example-session` は架空の値である。実際の調査では見つけたログの `session_id` に置き換える。
会話IDを持たない起動前の失敗は、期間・サービスで探す。分散配置では `host:="rtc-example"` のように設定済みのホスト識別子も加える。
ログの時刻はUTCで記録されるため、表示時刻と調査時刻のタイムゾーンを確認する。

## 内容の記録を切り替える

対話本文と音声生成の詳細は、どちらも既定で有効である。対象サーバーの `env/auth-logging.env` を編集する（該当行の `#` を外して値を書き換える）。

| 設定                              | 記録する内容                                           | 再作成するサービス                                                                                             |
| --------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `SINCRO_LOG_CONVERSATION_ENABLED` | 音声認識、利用者入力、応答の本文                       | `speech-extractor`、`speech-recognizer`、`text-processor`、`voice-synthesizer`、`agent-server`、`llama-server` |
| `SINCRO_LOG_SYNTHESIS_ENABLED`    | 読み上げ本文、話者・生成条件、キャッシュ結果、処理時間 | `voice-synthesizer`、`vector`                                                                                  |

両方の経路で本文を止める例は次のとおり。値は `true` または `false` とし、空欄にしない。

```dotenv
SINCRO_LOG_CONVERSATION_ENABLED=false
SINCRO_LOG_SYNTHESIS_ENABLED=false
```

会話を終えてから、変更した設定を受け取るサービスを再作成する。通常の `full,chat` 構成で両方を変更した場合は次を実行する。

```sh
docker compose up -d --no-deps speech-extractor speech-recognizer text-processor voice-synthesizer agent-server llama-server vector
```

片方だけ変更した場合は表の対象だけを指定する。分散配置では各ホストの設定を揃え、そのホストに配置した対象だけを再作成する。`restart` だけでは環境変数の変更は反映されない。
変更後の短い確認会話を期間で絞り、本文の有無と通常の処理・失敗ログが残ることを確認する。確認内容にも秘密を使わない。

停止しても保存済みログ、Mastraの会話履歴、認識音声・結果の保存、Redis・S3の音声キャッシュは消えない。
音声生成の記録を止めても、VOICEVOXの要求URLはDockerのローカルログキャッシュに残り得る。中央では除去されるが、ローテーションやコンテナ削除までは管理者が`docker compose logs`等で読める。
LLMやVOICEVOX内部の詳細診断も減るため、コンテナの状態や周辺サービスの処理結果と合わせて調べる。

## 字幕が出ないとき

会話IDが分かれば、次の `example-session` を置き換えてRTCの段階を時刻順に並べる。会話IDがまだなければ、`_time:1h event:="browser_diagnostic" client_id:="example-client"` で対象タブを探す。`received_at` はRTCが診断を受け取った時刻である。受信記録もない場合は、端末のマイク許可・シグナリング要求の結果とフロントの到達性を端末側で確かめる。

```logsql
_time:1h service:="sincro-rtc" session_id:="example-session" | sort by (_time)
```

| 最後に確認できた段階               | 次に確認すること                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 接続試行                           | `pipeline_connect_failed` の `peer`、`connect_stage`、`reason` と、同じ `generation` の `pipeline_connect_result` を見る。再試行で成功したらその時刻以降を追う。                                                                                                                                                                              |
| `stage=recognition_request_sent`   | 認識器へ要求を送信済み。同じ `session_id` と `speech_id` の `recognizer_result_received` を探す。見つからなければ認識器側の処理・WebSocket終了を確認する。要求自体がなければマイク入力、RTCの音声受信と区間抽出から調べる。                                                                                                                   |
| `stage=recognizer_result_received` | 認識結果はRTCまで届いている。利用者の字幕が出なければRTCの `operation=publish_text` の失敗と、ブラウザーのDataChannelの受信・字幕表示を調べる。暫定認識だけの間は応答処理に進まない。                                                                                                                                                         |
| `stage=processor_request_sent`     | 確定認識が応答処理へ渡った。同じ `sequence_id` の `conversation_processing` の `outcome` と `processor_result_received` を確認する。AgentServerを使う会話なら、同じ `session_id` の `agent_request_started`、`agent_request_dispatched`、`agent_request_failed` を見る。引き渡しはSSE応答の開始で、生成の完了はTextProcessorとRTCで確認する。 |
| `stage=processor_result_received`  | 返答の断片がRTCに届いた。`end_of_response=true` なら最終結果まで受信済み。返答字幕が出なければ、RTCの文字出力、DataChannel、端末の描画の順に確かめる。                                                                                                                                                                                        |

段階によって記録されるIDは異なる。`session_id` で始め、認識要求にある `speech_id` と `sequence_id` で発話と応答系列を対応付ける。接続と中断の `generation` を使って再接続前後を区切る。すべての行に四つのIDを同時指定すると、IDのない段階が検索結果から消える。

## 返答字幕は出るが音が出ないとき

同じ会話の合成要求、生成、配送、RTC受信を並べる。

```logsql
_time:1h session_id:="example-session" (stage:="processor_result_received" OR event:="synthesis_received" OR event:="synthesis_processing" OR event:="synthesis_generated" OR event:="synthesis_delivery" OR stage:="synthesizer_result_received" OR event:="pipeline_interrupted") | sort by (_time)
```

1. `processor_result_received` の `voice_text_present` を見る。`false` の断片では合成要求は発生しない。`true` で `synthesis_received` がなければ、RTCの `operation=send_synthesis` の失敗と合成サービスへの接続を調べる。
2. 合成側では `session_id`、`sequence_id`、`speech_id` で絞り、同じ接続内は `request_number` も合わせる。`synthesis_processing`、`synthesis_operation` で生成・キャッシュ・エンジンの失敗を探す。生成が進んでも `synthesis_delivery` が `operation=send`、`outcome=failed` なら、次の確認先は合成サービスとRTCのWebSocketである。
3. RTCで `stage=synthesizer_result_received` を探す。`request_id` と `chunk_sequence` は受信した音声片、`confirmed=true` は最終片を示す。中断があれば同じ世代の `synthesis_unreceived` と `discarded_audio` を確認する。前者は要求と最終受信の差、後者はRTC内部キューの破棄件数である。
4. RTCまで受信済みなら音声復号と `operation=encode_opus` / `write_rtp` の失敗を探す。次は端末のWebRTC受信統計、音声トラック、再生許可、ミュート、音量、出力デバイスを確認する。サーバーの送信成功から実機の再生完了は判断できない。

対話本文と音声生成の詳細を無効にしても、これらの処理段階、結果、IDと件数は追える。実際の字幕の文言、読み上げ内容、端末で聞こえた音は中央ログの判定対象外である。

## サービスが見つからないとき

最初に、問題が起きた時間帯の探索・登録・DNS監視をまとめて検索する。

```logsql
_time:1h (event:="service_discovery" OR event:="service_registration" OR event:="bandog_dns") | sort by (_time)
```

`host` と `service` は**ログを出した側**を表す。Python・bandogは `target_service`、RTCの探索は `peer` で監視対象を選ぶ。シェルの登録結果は登録元のサービスで絞る。各出力元について、最後に成功した探索・登録、最初の異常、その後に候補を取得できた時刻を順に照合する。

| 最初に見つかった異常                                         | 最後に確認できた段階と次の確認先                                                                                                                                                        |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pythonの `no_passing_instances`、RTCの `no_healthy_instance` | Consulから応答があり、正常候補は0件。登録元の `stage=register` と直近の成功・要約を確認し、Consulで対象サービスの登録IDと各チェックの状態を調べる。登録成功後にもチェックは失敗し得る。 |
| 探索の `connection_failed` / `timeout`                       | 呼び出し元でConsulへの接続・応答待ちが失敗した。対象サービスの稼働状態は未判定。呼び出し元のConsulエージェントとその到達性を確認する。                                                  |
| `bandog_dns` の異常                                          | bandogから見たDNSの状態である。対象の登録・チェックと、bandogが使うDNSを確認する。                                                                                                      |

## 中央ログが途切れたとき

中央を利用できない場合は、**出力元ホスト**で稼働中と同じCompose設定を使い、収集・転送と各コンテナのローカルログを確認する。

```sh
docker compose ps --all vector log-observer log-router consul-agent consul-logging-registrar
docker compose logs --tail 100 vector log-observer log-router
docker compose logs --tail 100 <対象サービス名>
```

Dockerのデュアルロギングキャッシュ（Vector自身は`local`ドライバー）により、収集先や中央が停止している間も通常の範囲で各コンテナのローカルログを`docker compose logs`で確認できる（ドライバー書込失敗時などの欠落を除く）。コンテナのログが出ていれば、Vectorの稼働状態とループバック待受ポート（既定`127.0.0.1:24224`）、バッファの空き容量、転送先のConsul登録を調べる。中央ホストでは `docker compose ps victoria-logs` と検索画面のURL・保持期間を確認する。

ループバックの24224番ポートがホスト上の他サービスと競合する場合は、`env/advanced.env` の `SINCRO_LOG_COLLECTOR_PORT` を空きポートへ変更し、全サービスを再作成して反映する。Vectorが停止していても会話サービスや初期化コンテナの起動・処理は継続する。

中央を参照できる場合は、まず次の検索で異常を探す。以前の `level=info` の異常も同じ条件で見つかる。

```logsql
_time:1h event:="observer_query" status:="critical"
```

見つけた行の `host`、`service=log-observer`、`source`（`collector_state` または `logging_delivery`）で対象を絞り、時刻順に前後の状態を見る。次の例では配送監視の最後の `passing`、最初の `critical` と同じ対象の次の `passing` が復旧の手掛かりになる。記録が途絶えたままなら出力元ホストの`docker compose logs`へ戻る。

```logsql
_time:1h service:="log-observer" event:="observer_query" source:="logging_delivery" | sort by (_time)
```

- `delivery_retrying` は配送の滞留を示す。`logging_delivery` のバッファ件数・送信エラー・最終成功観測時刻を見て、転送先と中央の受理を確認する。
- `delivery_discarded` は破棄の増加を示す。同じ期間の `event=logging_discarded` の `count` で確認する。
- `collector_metrics_unavailable`、`collector_unavailable`、`collector_state_stale` はVectorの停止・Fluent受信異常・観測不能を示す。`logging_loss_unknown` の区間を調べる。`loss_count=null` は件数不明である。再起動の `logging_recovery` と、実際の `passing` への復旧を照合する。

サービス・イベント・重大度別の行数は次の検索で比較できる。変更前後で期間の長さ、ホスト、サービスを揃える。要約1行は監視1回とは限らない。死活確認・登録の成功回数は `success_count`、配送の件数は `sent_count` と個別の状態変化行を確認する。

```logsql
_time:1h | stats by (service, event, level) count() as rows
```

個別のConsulチェックやホストの状態は中央の収集対象外である。原本の保持と収集範囲は[ログ基盤設計](../design/infrastructure/logging.md#コンテナ状態とチェック診断)を参照する。

中央の保持期間は `env/auth-logging.env` の `SINCRO_LOG_RETENTION` で指定し、既定は `7d` である。変更後は中央の `docker compose up -d --no-deps victoria-logs` で反映する。
期限外のログは投入時にも破棄される。保持期間は容量上限ではないため、中央と各ホストのディスク空き容量を別に監視する。
必要な記録は期限前に退避する。

## 停止中のログを回収する

中央が停止している間は、各ホストのVectorが `vector-data` のディスクバッファ（通常ログ・死活確認ログ各約256MiB）へ受理済みログを保持する。
中央の復旧後、保持されていたログは自動で再配送される。停止中の時刻で検索し、回収できた範囲を確認する。

Vector自身が一時停止・再作成された場合、稼働中コンテナのログはDockerデーモンの非同期バッファ（`fluentd-buffer-limit=4096`件と `non-blocking` 4MiB）が保持し、Vector再開後に自動再送される。
一方、ホストのjournalへ依存しない構成のため、次の区間は中央へ自動回収できない。

- Vector停止中や起動完了前に終了・削除された短命コンテナのログ、およびDocker非同期モード終了時の未送信残余（`restart: "no"`の初期化コンテナは通常 `docker compose logs <サービス名>` でローカル確認できる）
- Dockerの非同期バッファ上限を超過した分や、Dockerデーモン停止・ホスト再起動前にVectorへ未到達だった分
- Vector自身の起動前エラー（`docker compose logs vector` でローカル確認する）

`logging_loss_unknown`、`logging_discarded`、`logging_recovery`、`logging_delivery` を検索し、欠落の可能性と配送の回復を調べる。
収集・配送が復旧すればConsulチェック（`SincroLogCollector` / `SincroLogObserver`）とbandogは自動で正常（`passing`）へ戻る。過去の欠落記録や旧 `journal-gap.json` の残存による手動解除は不要である。
`vector-data` を消して復旧を試みない。保持・回収の限界は [ログ基盤設計](../design/infrastructure/logging.md#原本バッファ復旧) を参照する。

### 旧journald方式からの移行

既存の `victoria-logs-data`、`vector-data`、`observer-data` ボリュームを保持したまま移行できる（`docker compose down -v` は実行しない）。

1. 旧方式でホストjournalに残っている未配送ログが必要な場合は、コンテナ再作成前にホスト側で退避する。移行後のVectorはホストjournalを読み取らないため、未配送分は自動回収されない。
2. ルート `.env`（または `env/` 配下）から廃止された `SINCRO_LOG_JOURNAL_DIR` と `SINCRO_LOG_RUNTIME_JOURNAL_DIR` を削除する。`127.0.0.1:24224` が他サービスと競合する場合だけ `env/advanced.env` で `SINCRO_LOG_COLLECTOR_PORT` を指定する。
3. 先に収集基盤（`vector`・`log-observer`）を更新・起動し、その後に対象プロファイルの他コンテナを再作成する。
    ```sh
    docker compose up -d --build --no-deps vector log-observer
    docker compose up -d
    ```
4. `docker compose ps` とConsulチェックで `vector`・`log-observer`・`bandog` が正常であることを確認する。`vector-data` に旧 `journal-gap.json` が残っていても監視を阻害せず、中央の既存ログと過去の欠落履歴はそのまま検索できる。

## バックアップと復元確認

中央ホストのリポジトリルートで実行する。事前に中央ボリューム外の保存先ディレクトリを用意し、空き容量と管理者だけが読み書きできる権限を確認する。
次のスクリプトは中央だけを一時停止し、ファイル一式を保存して、実行前に稼働していた中央を再起動する。停止中は検索・投入できない。
既存の同名ファイルは上書きしない。分散配置では `-f` を含む引数を、中央ホストで利用する構成一式に合わせる。

```sh
sh scripts/logging/backup.sh /backup/sincromisor-logs.tar --env-file .env -f compose.yml
```

失敗時も元の稼働状態への復帰を試みるため、終了コードと `docker compose ps victoria-logs` を確認する。
ホスト故障にも備える場合は、会話を含み得るバックアップを管理者用の転送路で別ホストへ保存する。

復元確認は、バックアップ元と同じ版の中央イメージがあるDockerホストで実行する。

```sh
sh scripts/logging/restore-check.sh /backup/sincromisor-logs.tar ghcr.io/sincromisor/victoria-logs:v1.56.0
```

コマンドは毎回、公開ポートを持たないコンテナと専用の一時ボリュームを用意する。
バックアップ中のUTC日付から保持期間を決めて起動し、検索できた行数を `{"rows":"123"}` の形式で表示する。
成功・失敗どちらでもコンテナの終了時に確認用コピーを回収する。本番への切替は検索確認後に管理者が停止時間と対象を決めて行う。
バックアップ以降に中央だけへ受理されたログは復元できない可能性があり、Vectorが受理済みログを必ず再送するわけではない。その区間を復元記録へ残す。
