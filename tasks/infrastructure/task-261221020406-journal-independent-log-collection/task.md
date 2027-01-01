# ホストのjournalに依存しないComposeログ収集へ移行する

## 背景と目的

現在はComposeサービスの標準出力・標準エラーをDockerの `journald` ログドライバーでホストのjournalへ保存し、Vectorが読取専用で共有されたjournalから収集する。ホストの保存方式やローテーションによって確定済みの読取位置が消失すると、Vectorが `journal-gap.json` を作成し、ログ収集・配送が再開してもlog-observerとbandogの異常状態が継続する。

ホストのjournalを経由しないログ収集経路へ移行し、Sincromisorの起動・稼働・ログ収集をホストのjournalの保存方式、保持期間、読取権限および過去の読取位置から独立させる。現在の収集・配送の正常性と過去の欠落記録を区別する。

関連する過去の設計判断は[Dockerソケット依存の廃止](../task-261011201056-compose-logs-without-docker-socket/task.md)と[導入時のjournal設定の廃止](../../documentation/task-261215023018-clarify-journal-scope/task.md)を参照する。

## 設計判断と変更範囲

- Dockerのログドライバーから収集サービスへ直接送る方式など、標準出力・標準エラーをアプリケーションの個別改修なしに取得できる方式を選定する。Dockerデーモンから受信先への到達方法、収集サービス自身の起動・ログ取得、中央・受信先が停止した場合のバッファと回収、再起動時の扱いを公式仕様と隔離Composeで確認してから採用する。
- [ログ基盤設計](../../../documents/design/infrastructure/logging.md)の収集対象、識別子、秘匿処理、非同期配送、中央VictoriaLogsへのConsul経由の配送を維持する。保存方式の変更による回収範囲・欠落・重複の限界を明示する。DockerソケットやDocker管理APIへのアクセス、ホスト全体のファイル共有、特権モード、ホスト監視の再導入は行わない。
- `compose/*.yml` のログドライバー、[収集サービス定義](../../../compose/log-collector.yml)、[Vector設定](../../../configs/vector.toml)、`Docker/logging/` のイメージ・収集確認・observer、関連するテストを変更する。ホストjournalのマウント、設定キー、journalctlによる入力・カーソル検査、過去の欠落マーカーに依存した死活判定を撤去する。
- 受信先の待受・公開範囲、失敗時の有限バッファと再試行、収集状態の観測方法を定める。ログ基盤が停止しても会話サービスや初期化処理が起動・継続でき、収集サービス自身のログが循環や起動時の相互依存を生まない構成にする。
- 配布設定、設定例、[Compose設計](../../../documents/design/infrastructure/compose.md)、[保存領域設計](../../../documents/design/infrastructure/storage.md)、[ログ利用ガイド](../../../documents/guides/logging-troubleshooting.md)および関連導入文書を同期する。既存の中央ログと保存領域を保持し、旧方式の未配送ログを取り扱う移行手順と移行時の回収限界を記載する。

## 完了条件

- [x] 配布Composeの全サービスがjournalに依存しないログ収集経路を使用する。ホストjournalが空・不存在・読取不能でも、起動とログ収集が成功し、Vector・log-observerの正常性が影響を受けない。他の監視対象が正常な条件ではbandogも正常となる。
- [x] 自前サービス、第三者製品、短時間で終了する初期化コンテナ、ログ基盤自身のログを収集し、既存のプロジェクト・サービス・コンテナ・ホスト識別とログ検索・秘匿処理を維持する。
- [x] 収集・中央配送の停止および再開時に、会話サービスの起動と処理をログ基盤の正常性に依存させず、採用方式で保持されたログを再配送できる。保存できなかった区間や件数について観測可能な情報を記録する。収集先停止中にログドライバーで捨てられた未観測分を含め、不明な件数は `null` として扱う。
- [x] 現在の収集不能・配送異常を検知してConsulとDockerの死活判定へ反映し、復旧後は自動で正常に戻る。過去の欠落記録や旧 `journal-gap.json` の残存による手動解除は不要となる。旧ログの欠落履歴は保持する。
- [x] 既存の中央保存を引き継げる更新手順と新しい収集経路の設計が文書化され、廃止したjournal依存の設定・手順・検査が配布構成に残らない。

## 確認方法

- 新しい収集方式の選定時に、通常起動と受信先停止中の起動を隔離Composeで実際に確認する。採用理由、保存できる範囲、移行時の影響を記録する。
- 配布構成の静的検査と、既存のログ収集・配送・障害診断・死活確認試験を新しい入力経路に合わせて実行する。ホストjournalを渡さず、短命コンテナを含むテスト用ログが中央へ届くことを確認する。
- 収集サービス・中央の停止と再開、旧欠落マーカーを含む既存保存領域からの更新を隔離環境で再現する。受理済みログの保持、再配送、欠落の記録、監視の自動復旧を確認する。

## 実装・確認結果

### 採用方式と網羅性・妥協点

- Vector以外の全配布Composeサービス（計32サービス定義）をDockerの `fluentd` ログドライバー（`fluentd-address=127.0.0.1:${SINCRO_LOG_COLLECTOR_PORT:-24224}`、`fluentd-async=true`、`fluentd-buffer-limit=4096`、`fluentd-retry-wait=1s`、`fluentd-sub-second-precision=true`、`fluentd-request-ack=true`、`mode=non-blocking`、`max-buffer-size=4m`、`labels=com.docker.compose.project,com.docker.compose.service`）へ移行し、Vector 0.63.0の `fluent` ソース（TCP 24224、ホスト公開はループバック限定）で受信する構成とした。ホストのjournalマウント、Dockerソケット、特権モードは使用しない。
- Vector自身は循環と起動時相互依存を防ぐためDockerの `local` ドライバー（`max-size=10m`、`max-file=3`）とし、実行中の診断だけを `internal_logs` から固定語彙 `vector_runtime`（理由別に60秒あたり10件の頻度制限付き）へ変換して中央へ送る。`start-vector.sh` は `/proc/self/mountinfo` から64文字コンテナIDを取得して環境変数へ渡す（取得不能時はホスト名）。`container_fluent` では対象外プロジェクト・識別子欠落・外部からの `service="vector"` 偽装を破棄する。
- Vector送信先（`central`・`probe_central` ともに約256MiBのディスクバッファ）で `acknowledgements.enabled = false` としつつ、Docker側で `fluentd-request-ack=true` を有効にすることで、5分間の死活確認集約（`reduce`）滞留中でも同一コンテナの後続ログが0.00sで通過し、かつVector停止直後の1件目も再起動後0.80sで再送されることを隔離環境で実証した。
- ホストjournalに依存しない妥協点として、Moby非同期モード（`ForceStopAsyncSend`）による短命コンテナ終了時の未送信残余や、Vector停止中・起動競合中に終了した短命コンテナ、Dockerバッファ上限（4MiB＋4,096件）超過分、およびVector起動前エラーは中央へ遡及回収しないことを設計・ガイドへ明記した。`restart: "no"` の初期化コンテナやVector起動前ログは通常の範囲で `docker compose logs` によるローカル確認が可能であり、未観測の欠落件数は `loss_count=null` として扱う。
- `Docker/logging/vector/Dockerfile` を `timberio/vector:0.63.0-debian` 基底へ簡素化し、`check-journal-cursor.sh`・`log-journal-fixture.mjs`・`SINCRO_LOG_JOURNAL_DIR` / `SINCRO_LOG_RUNTIME_JOURNAL_DIR` を撤去した。`check-vector.sh` はHTTP API（8686）とFluent TCP受信口（24224）をGNU `timeout` 制限下で検査する。`log-observer` は `journal-gap.json` による異常継続を撤去し、両送信先のバッファ上限指標・再起動なし復旧時の終了時刻記録・HTTP goroutineの終了待機を備えた。

### 確認結果

- Compose静的検査: `compose.yml`、+`compose/distributed.yml`、+`compose/management.yml` の `docker compose --env-file examples/compose.env config --quiet` がすべて成功。
- Go単体・競合検査: `Docker/logging/observer/` の `gofmt`・`go vet`・`go test -race` 5件（旧 `journal-gap.json` 残存時の正常維持、再起動なし復旧記録、`probe_central` 指標欠損検知を含む）が通過。
- Vector設定検査: `vector test` 21件が `SINCRO_LOG_SYNTHESIS_ENABLED=true` / `false` の双方で通過。シェルの `bash -n` 通過。
- 隔離Docker・Compose試験（ホストjournalなし・一時イメージ使用）:
    - `scripts/tests/vector-healthcheck.test.mjs`: 3/3通過（空journal・`/run/log/journal` 不存在環境での起動状態・API/Fluent遷移、`timeout`＋`--init` 回収）。
    - `scripts/tests/log-collector.test.mjs`: 通過（受信先停止中の通常サービス・`network_mode: none` 初期化コンテナ起動、起動後のバッファ回収、稼働中短命初期化コンテナ、Vector自身の64文字ID `vector_runtime`、正規化・偽装防止・プロジェクト分離、Consul登録解除・停止、中央停止・IP変更、Vector停止・旧 `journal-gap.json` 残存ボリュームからの自動復旧と `logging_loss_unknown` / `logging_recovery` 記録）。
    - `scripts/tests/log-multihost.test.mjs`: 通過（独立ループバックポートを持つ2収集元から中央1台への識別配送）。
    - `scripts/tests/log-diagnostics.test.mjs`: 通過（本番Go/Python JSONL 48行の中央照合・秘密印0件）。
    - `scripts/tests/logging-foundation.test.mjs`・`scripts/tests/log-healthchecks.test.mjs`: 通過。
- 文書・構造・独立レビュー: `npm run tasks:check:structure`（警告0・失敗0）、`npm run tasks:fixlinks -- --check`、変更MarkdownのPrettier検査、およびCodexサブエージェントによる独立差分レビューと再検証を実施し、指摘事項（`fluentd-buffer-limit` の件数単位化、`reduce` 集約とACKの非競合化、`probe_central` 指標検査・欠落区間終了時刻・64文字IDフォールバック・妥協点記述）をすべて反映した。コメント点検: PASS。

### 検証用イメージの追跡と後片付け

- 接続先コンテキスト `default` で一時イメージ `local.sincromisor.test/vector:task-261221020406-journal-independent-log-collection`（`b42a7fea3578`）・`local.sincromisor.test/log-observer:task-261221020406-journal-independent-log-collection`（`0f075a797688`）を作成して検証し、完了後に `docker image rm` で両方を削除した。残存一時イメージは0件、完了時の `docker system df` はImages 42件（84.24GB）・Build Cache 90.46GB、`/var/lib/docker` 空き容量111GiB（作業前と同水準）。

### 未実行事項・残る制約

- `scripts/tests/log-probe-replay.mjs` は単体バイナリ環境変数（`VECTOR_BIN` / `VICTORIA_LOGS_BIN`）未設定のためスキップ（コードはFluent入力＋ディスクバッファ再起動試験へ更新・構文確認済み）。
- 複数物理ホスト間のネットワーク到達確認および実稼働環境への適用は本タスクの対象外。
- `sincromisor-net` 内の他コンテナから `vector:24224` への到達に対する暗号学的認証は提供しない（設計文書へ明記済み）。
