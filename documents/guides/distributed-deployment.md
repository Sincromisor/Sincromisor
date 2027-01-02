# 処理を複数ホストへ分散する

## 目的と前提

WebRTC の入口（RTC ホスト）と、GPU を使う音声処理・会話生成（下流ホスト）を別サーバーへ分散配置するための手順である。両ホストを管理 LAN または管理 VPN で相互接続しておく。

単一ホストで別端末から使うだけなら分散構成は不要であり、[サーバー1台を別端末・WSL2から使う](remote-access.md) を参照する。公開ポートの全体定義は [Compose 設計](../design/infrastructure/compose.md#公開ポートの選択)、Consul のポート要件は [Consul 設計](../design/infrastructure/consul.md#複数ホストの接続設定) に従う。

## 設定ツールで親を作成して子を参加させる

各ホストで同じ公開版を用意し、リポジトリのルートで [設定ツール](../design/infrastructure/config-tool.md) を実行する。既存設定は最初に `import` で移行できる。手書きで進める場合は次節から始める。

1. 親ノードで管理 IPv4・ノード名・担当機能を選ぶ。以下の例では `logs,s3,chat,processor` を担当させ、AgentServer と処理サービスを同居させて管理経路の追加を省く。

    ```sh
    ./scripts/sincromisor-config init --preset primary
    ./scripts/sincromisor-config doctor --preflight
    docker compose up -d
    ./scripts/sincromisor-config join-info --out cluster.join
    ```

2. `cluster.join` を安全な経路で各子ノードへ渡す。ファイルは権限 `0600` で生成される。参加情報は暗号化されておらず、管理トークンと S3 鍵の両方を含むため、チャットや公開ログへ貼らず、取り込み後に安全に破棄する。共有鍵を別経路で配布する場合は `join-info --without-secrets --out cluster.join` を使い、必要な共有値を各子ノードの `env/secrets.env` にあらかじめ設定する。外部 API キーは参加情報に含まれない。
3. 各子ノードで管理 IPv4、固有のノード名、担当機能を選ぶ。例として `rtc`（Caddy のフロントエンド配信や `bandog` の `SincroFrontend` 監視も含める場合は `frontend,rtc`）、`extractor`、`recognizer`、`synthesizer` をそれぞれ割り当てる。必要であれば音声翻訳用の子ノードを追加する。親ノードの TCP 8301 への到達性を事前確認するには `--check` を付ける。

    ```sh
    ./scripts/sincromisor-config join --in cluster.join --check
    ./scripts/sincromisor-config doctor --preflight
    docker compose up -d
    ```

    `join` を引数なしで実行すると、1 行の参加情報を対話で貼り付けられる。`--in -` は標準入力の先頭行から読み込み、`--manual` は共通設定を対話で手入力する。RTC ノードを別端末から利用する場合は [HTTPS と UDP の設定](remote-access.md) も参照する。

4. 全ノードを起動した後に各ホストで `./scripts/sincromisor-config doctor --distributed` を実行する。親ノードの `bandog` は、すべての担当サービスが揃うまで異常を示すことがある。
5. 共通設定を変更した後は、親ノードで新しいファイル名の参加情報を発行し、各子ノードで `./scripts/sincromisor-config sync --in updated.join` を実行する。共有鍵を含めない同期では既存の鍵を保持する。手書き変更がある場合は差分を確認してマニフェストへ取り込む。不要サービスの停止や Consul 登録解除が必要な場合は旧設定のまま実行し、保存後に案内に従って対象コンテナを再作成する。

## 1. ホストごとの役割を決める

| 配置先                                   | `.env` の `COMPOSE_PROFILES` | `COMPOSE_FILE`（Linux は `:` 区切り）                                                                                                               |
| ---------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| RTC 専用ホスト                           | `rtc`                        | `compose.yml:compose/distributed.yml:compose/distributed-member.yml:compose/management.yml`（同梱フロント＋ログ収集を起動し `127.0.0.1:8001` 公開） |
| 下流・中央ログのホスト                   | `backend,chat,logs`          | `compose.yml:compose/distributed.yml`（Consul・音声処理・AgentServer・LLM・中央ログ。管理 API 併用時は `management.yml` 追加）                      |
| 下流とローカルの画面・RTC を兼ねるホスト | `full,chat`                  | 下流と同じ。ローカル RTC を使う場合はメディア IPv4 とバインド先も設定する。                                                                         |

中央ログ（`logs`）はクラスター全体で 1 台だけに置く。RTC 専用ホストは同梱フロントエンドを 8001 番ポートで配信するため通常 `frontend` は不要だが、親側で `full` を起動せず `bandog` の `SincroFrontend` 監視や 8086 番の Caddy を使う場合はいずれか 1 台へ `frontend` を配置する。

### 音声認識と合成を分ける場合

手動設定では、親ノードの `COMPOSE_PROFILES` に `primary,logs,s3,chat,processor` を指定し、子ノードごとに `rtc`、`extractor`、`recognizer`、`synthesizer`、`translate` などを割り当てる（複数担当はカンマ区切り）。AgentServer はループバック限定のため、別ホストの `processor` から接続する場合は管理経路を用意し `SINCRO_PROCESSOR_MASTRA_URL` を指定する。

子ノードの `COMPOSE_FILE` は `compose.yml:compose/distributed.yml:compose/distributed-member.yml` とし、別ホストの S3 を参照する認識・合成・`backend` の子ノードでは末尾に `:compose/distributed-remote-s3.yml` を追加する。共有鍵を揃え、S3 ホスト側でバケット作成が完了してから利用側を起動する。S3 ホストでは `SINCRO_S3_PUBLIC_BIND_HOST` に管理 IPv4 を指定し、参加ホストからだけ TCP 8333 を許可する。Redis は合成ノードと同居し、外部へ公開しない。

## 2. 各ホストの設定を揃える

各ホストのリポジトリルートで `.env` と `env/` を編集する。全ホスト共通のシークレット（`SINCRO_AGENT_ADMIN_TOKEN` や S3 鍵）が必要な場合は [シークレット設定例](../../examples/env/secrets.env) を参照して `env/secrets.env` を揃える。

| 設定                            | 設定ファイル          | RTC ホスト                        | 下流ホスト                                     |
| ------------------------------- | --------------------- | --------------------------------- | ---------------------------------------------- |
| `SINCRO_CONSUL_PUBLISH_HOST`    | `env/distributed.env` | RTC ホストの管理 IPv4             | 下流ホストの管理 IPv4                          |
| `SINCRO_CONSUL_ADVERTISE_ADDR`  | `env/distributed.env` | RTC ホストの管理 IPv4             | 下流ホストの管理 IPv4                          |
| `SINCRO_CONSUL_SERVER_HOST`     | `env/distributed.env` | 下流ホストの管理 IPv4             | 同居する `sincro-consul-server`                |
| `SINCRO_PION_SERVICE_BIND_HOST` | `env/distributed.env` | RTC ホストの管理 IPv4             | ローカル RTC 併用時は下流ホストの管理 IPv4     |
| `SINCRO_PION_PUBLIC_IPV4`       | `.env`                | ブラウザーから届く RTC の IPv4    | ローカル RTC 併用時は到達可能な IPv4           |
| `SINCRO_PION_MEDIA_BIND_HOST`   | `.env`                | メディア受信用 NIC IPv4/`0.0.0.0` | ローカル RTC 併用時は受信用 NIC IPv4/`0.0.0.0` |
| `SINCRO_LOG_HOST`               | `env/distributed.env` | 一意名（例: `rtc01`）             | 一意名（例: `backend01`）                      |

下流ホストでは `env/distributed.env` の担当サービス登録先（`SINCRO_EXTRACTOR_PUBLIC_BIND_HOST`、`SINCRO_RECOGNIZER_PUBLIC_BIND_HOST`、CPU 認識器使用時は `SINCRO_CPU_RECOGNIZER_PUBLIC_BIND_HOST` と `PORT=8006`、`SINCRO_PROCESSOR_PUBLIC_BIND_HOST`、`SINCRO_SYNTHESIZER_PUBLIC_BIND_HOST`、日本語解析を別ホストから呼ぶ場合は `SINCRO_ANALYZER_PUBLIC_BIND_HOST`、S3 を別ホストへ分離する場合は `SINCRO_S3_PUBLIC_BIND_HOST`）を各担当ホストの管理 IPv4 へ揃える。各ホストの時刻は同期する。

管理ネットワークでは、RTC から下流 API の TCP `8002`〜`8005`（必要に応じ `8006` / `8008` / `8009`）、別ホスト S3 を使う場合の TCP `8333`、中央ログ TCP `9428` へ到達でき、Consul サーバー TCP `8300`・TCP/UDP `8301` および各ホスト `consul-agent` の TCP/UDP `8311` が相互到達できることを確認する。管理ポートは参加ホストに限定し、インターネットへ公開しない。

## 3. 下流ホストから順に起動する

両ホストで同じ公開版のソース・イメージを用意し、まず下流ホストのリポジトリルートで起動する。

```sh
docker compose config --quiet
docker compose config --services
docker compose up -d
docker compose ps -a
```

下流ホストの準備完了を確認してから、RTC 専用ホストでも同じコマンドを実行する。

- RTC 専用ホストの HTTPS 終端は、画面と API を含めて `http://127.0.0.1:8001` へ転送する（`management.yml` 有効時）。
- `--profile rtc` の追加だけでは `.env` の `COMPOSE_PROFILES=full,chat` を置き換えられないため、RTC ホストは `.env` 自体を `rtc` にする。`-f` を手動指定すると `COMPOSE_FILE` を上書きするため必要なファイルを省かない。

## 4. ホスト間の接続を確認する

1. 各ホストで `docker compose ps -a` を確認し、RTC ホストで `docker compose exec -T consul-agent consul members` によりクラスター参加を確認する。
2. Consul 管理 UI（下流ホストの `127.0.0.1:8500` へ SSH 転送等）またはログで、下流サービスのチェックが `passing` であることを確認する。
3. 利用端末から HTTPS 画面と短い会話（認識・応答音声）を確認し、[ログ検索](logging-search.md) で各 `host` のログ到着を確認する。

不調時は [障害切り分け](logging-troubleshooting.md) を参照する。
