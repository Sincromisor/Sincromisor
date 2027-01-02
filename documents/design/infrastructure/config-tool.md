# 配備設定ツール sincromisor-config

## 要約

[設定ツール](../../../sincromisor-config) は、リポジトリのルートで実行する Go 製 CLI である。各ホストに置いた `sincromisor.yaml` を正本とし、[Compose](compose.md) が参照する `.env` と `env/*.env` の分割設定を生成する。コンテナの起動・停止や他ホストへのファイル転送は行わない。従来の手書き設定のままでも `validate` と `doctor` を利用できる。

## 初期化と移行

- 新規に構成する場合は `./scripts/sincromisor-config init` を実行する。`--preset` には `standard`、`chat-lite`、`sincro-lite`、`primary` を指定でき、`primary` は標準構成の親ノードを意味する。`--advanced` を付けると追加の設定項目も対話入力できる。
- 既存の手書き設定から移行する場合は、元の `.env` と `env/` の控えを安全な場所へ保管したうえで `./scripts/sincromisor-config import` を実行する。既存設定は上書きせず、`sincromisor.yaml` だけを新規作成する。取り込み時は Compose の引用符や変数参照を解釈し、ルート `.env` の値を優先する。コメント・元の書式・変数参照の式自体は保持しない。分散の登録先や追加ファイルを引き継げない場合は移行を中止する。
- 設定を変更するときは `./scripts/sincromisor-config edit [section]` を使う。対象セクションは `llm`、`speech`、`synthesizer`、`access`、`auth`、`storage`、`logging`、`capabilities`、`advanced` から選び、差分を確認して保存する（例: `./scripts/sincromisor-config edit storage`）。
- `--yes` で対話質問を省略する場合は、必要な値を `--set KEY=VALUE` で繰り返し指定する（例: `init --preset chat-lite --yes --set agent_llm_url=https://llm.example.test/v1 --set agent_llm_model=small`）。API キーや共有トークンはシェル履歴やプロセス一覧に残るため、コマンド引数に渡さず `env/secrets.env` に直接記載する。

## マニフェスト

次の例は、CPU 認識と軽量な音声合成を用いる分散構成の親ノードである。実際の環境で使える管理 IPv4 と一意のノード名に置き換えて使用する。

```yaml
mode: primary
preset: standard
node:
    name: main
    manage_ip: 192.0.2.10
    capabilities: [logs, s3, chat, processor]
    access:
        management: true
cluster:
    recognizer_layout: cpu-all
    llm_engine: llama
    synthesizer_engine: chibi
    chat_backend: specialist
    recognizer_storage: s3
    synthesizer_cache_policy: short
features:
    log_retention: 7d
overrides:
    SINCRO_LLAMA_CTX_SIZE: 4096
```

- `mode` の既定は `standalone`、`preset` の既定は `standard` である。分散構成では `mode` に `primary`（親ノード）または `member`（子ノード）を指定し、そのノードで担当する機能を `node.capabilities` に列挙する。指定できる機能は `rtc`、`frontend`、`backend`（抽出・認識・処理・合成の一括指定）、`extractor`、`recognizer`、`processor`、`synthesizer`、`analyzer`、`chat`、`translate`、`s3`、`logs` である。
- `node.access` には管理ポート追加（`management`）のほか、`pion_public_ipv4`、`pion_media_bind_host`、`pion_media_udp_port`、`frontend_bind_host` を指定する。ブラウザー向けの公開先は管理 IPv4 と独立して決める。
- `cluster` は上記の方式設定に加え、`consul_server_host`、`s3_host`、`auth_agent_server_url` を全ノード間で共有する。親ノードでは同居する Consul の内部 DNS を使い、子ノードへの参加情報には親の管理 IPv4 を渡す。実行時の S3 接続先は Consul から解決し、`s3_host` は `s3` 担当ノードの管理 IPv4 と一致するかの検証に使う。
- `features` には [設定一覧](../../../sincromisor-config/internal/schema/fields.go) の `SINCRO_` を除いた小文字名、`overrides` には独自項目を含む環境変数名を指定する。値は文字列へ変換して展開する。同じ項目はプリセット、`features`、`overrides`、`node.access`、`cluster`、分散時の自動設定の順で後の値を優先する。分散構成の `COMPOSE_FILE` と `COMPOSE_PROFILES` は `overrides` で上書きできない。
- 秘密情報は `env/secrets.env` に直接記載する。既存の秘密値は再生成時に読み直し、旧形式からも引き継ぐ。親ノードで共有鍵（管理トークン・S3 鍵）が未指定の場合は自動で発行する。独自の認証設定も `env/secrets.env` に置き、接続 URL へ鍵を埋め込まない。独自の `SINCRO_ENV_DIR` を使う場合はプロジェクト内の専用ディレクトリとし、Git と Docker ビルド対象から除外する。

## 分散参加と同期

- 親ノードで `./scripts/sincromisor-config join-info --out cluster.join` を実行すると、クラスター共通設定と共有鍵をまとめた参加情報を権限 `0600` のファイルとして出力する（`--out` 省略時は標準出力へ 1 行の文字列として出力する）。参加情報は暗号化されていないため、安全な経路で受け渡し、取り込み後に破棄する。共有鍵を別経路で配布する場合は `--without-secrets` を指定する。
- 子ノードで `./scripts/sincromisor-config join --in cluster.join`（標準入力は `--in -`、対話手入力は `--manual`）を実行すると、共通設定を引き継いだうえでノード名・管理 IPv4・担当機能だけを設定できる。`--check` を付けると親ノードの TCP `8301` への到達性も事前確認する。
- 親ノードで共通設定を変更した後は、新しい参加情報を発行し、各子ノードで `./scripts/sincromisor-config sync --in updated.join` を実行する。子ノード固有の `node` 設定を維持したまま `cluster` 設定と共有鍵だけを更新する。具体的な運用手順は [分散配置ガイド](../../guides/distributed-deployment.md#設定ツールで親を作成して子を参加させる) を参照する。

## 確認と反映

```sh
./scripts/sincromisor-config render --diff
./scripts/sincromisor-config render
./scripts/sincromisor-config validate
./scripts/sincromisor-config doctor --preflight
docker compose up -d
./scripts/sincromisor-config doctor
```

`--diff` と `--dry-run` はいずれもファイルを書き換えずに変更点と切替時の案内だけを表示する。不要になるサービスの停止や Consul の登録解除は旧設定のまま実行し、必要なモデルの準備と `docker compose up -d` による再作成は設定変更後に行う。

`render` は書き込み前に設定全体を検査し、一時ファイル経由で対象ファイルごとに置き換える（変更がない既存ファイルも再生成する）。複数ファイル全体を一括で原子的に更新するわけではないため、処理が途中で中断した場合は再度 `render` を実行して整合性を確認する。

`validate` は同梱モデルと API 名の組、Flash Attention と KV キャッシュ型、同梱推論のバッチサイズ・GPU 層数・待機時間、S3 鍵の許可文字、外部接続先、Passkey、公開アドレス、分散設定を検査する。`sincromisor.yaml` がある場合は実ファイルとの差分も確認し、最後に `docker compose config --quiet` を実行する。シェルの `COMPOSE_*` と `SINCRO_*` はファイルの値より優先され得るため、検査時および起動時は不要な環境変数を外す。

## 診断

`doctor --preflight` は設定検査に加え、Docker と Docker Compose のバージョン、ディスク・メモリ容量、GPU と推論精度の整合、対象モデル・辞書の配置、公開ポート・サブネットの競合、秘密ファイルの権限を確認する。容量は目安の判定であり、モデル内容の完全性や推論成功までは保証しない。

通常の `doctor` は常駐コンテナと初期化コンテナを区別して稼働状態を確認し、Consul のサービス登録・異常、フロントエンドの登録 IP と実コンテナ IP の一致、`bandog` とログ配送サービスの状態を調べる。`--distributed` を付けると参加ノード一覧、担当サービスの待受、下流サービスへの TCP 到達性、時刻同期の状態も確認する。Consul HTTP API は管理ポートを公開せず `docker compose exec -T consul-agent` 経由で参照する。外部 LLM・作業エージェントへの TCP 接続確認は `--check-external` 指定時のみ行う。

`--json` を指定すると、検査名 `check`、判定 `status`（`OK` / `WARN` / `FAIL`）、異常時の案内 `action` を持つ配列を出力する。`FAIL` が 1 件以上ある場合の終了コードは `1` とする。自動修復は行わない。

## 配布

[ラッパー](../../../scripts/sincromisor-config) は初回実行時に GitHub Releases から Linux amd64 版のバイナリを取得し、同じリリースの `checksums.txt`（SHA-256）と照合してから `.cache/sincromisor-config/` に保存する。次回以降はキャッシュを利用する。使用する版を固定するときは環境変数 `SINCROMISOR_CONFIG_VERSION` に履歴タグを指定し、再取得するときは `SINCROMISOR_CONFIG_UPDATE=1` を指定する。取得先とキャッシュ領域の保全は導入先で管理する。未公開の変更をローカルで試す場合は Go を用意し、`./scripts/sincromisor-config --local --help` を実行する。

## 変更時の確認

- 環境変数の追加・既定値変更・ファイル配置変更を行う場合は、`examples/compose.env` / `examples/env/*.env`、`compose/*.yml`、[設定一覧](../../../sincromisor-config/internal/schema/fields.go) を同時更新し、`cd sincromisor-config && go test ./... && go vet ./...` でテンプレートとの整合を確認する。
- プロファイルや分散オーバーレイを変更する場合は、生成結果の `docker compose config` 統合テストおよび `npm run test:infra:compose` を実行する。
- 配布処理やラッパーを変更する場合は、`npm run test:infra` と `node scripts/publish-images.mjs plan` を実行する。

[月次公開](image-publishing.md) と [分散参加の手順](../../guides/distributed-deployment.md) も参照する。
