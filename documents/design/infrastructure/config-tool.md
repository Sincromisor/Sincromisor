# 配備設定ツール sincromisor-config

## 要約

[設定ツール](../../../sincromisor-config) はリポジトリのルートで実行する Go 製 CLI である。各ホストに置いた `sincromisor.yaml` を正本とし、[Compose](compose.md) が読む `.env` と分割設定を生成する。コンテナの起動・停止や他ホストへの配布は行わない。従来の手書き設定のままでも `validate` と `doctor` が使える。

## 初期化と移行

- 新規の場合は `./scripts/sincromisor-config init` で構成を選ぶ。`--preset` で `standard`、`chat-lite`、`sincro-lite`、`primary` を指定できる。最後の指定は標準構成の親を意味する。`--advanced` で追加の変数を入力する。
- 既存の場合は設定の控えを安全な場所に保管し、`./scripts/sincromisor-config import` を実行する。マニフェストだけを新規作成する。既存値は Compose の引用符や変数参照を解釈し、ルートの設定を優先する。コメントや元の書式、変数参照の式は保存しない。分散の登録先や追加ファイルを引き継げない場合は、移行を中止する。
- `edit` では `llm`、`speech`、`synthesizer`、`access`、`auth`、`storage`、`logging`、`capabilities`、`advanced` を選び、変更点を見て保存する。例として `./scripts/sincromisor-config edit storage` で保存先を変更できる。
- `--yes` で質問を省略する場合は、必要な値を `--set KEY=VALUE` で繰り返し指定する。例として `init --preset chat-lite --yes --set agent_llm_url=https://llm.example.test/v1 --set agent_llm_model=small` が使える。鍵はコマンド引数に渡さない。

## マニフェスト

次の例は CPU 認識と軽量な合成を使う分散構成の親である。実際のネットワークで使える管理 IPv4 と一意のノード名に置き換える。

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

- `mode` の既定は `standalone`、`preset` は `standard`。分散時は `primary` または `member` とし、担当機能を `node.capabilities` に列挙する。`rtc`、`frontend`、`backend`（抽出・認識・処理・合成の一括指定）、`extractor`、`recognizer`、`processor`、`synthesizer`、`analyzer`、`chat`、`translate`、`s3`、`logs` を組み合わせる。
- `node.access` には上記の管理ポート追加のほか `pion_public_ipv4`、`pion_media_bind_host`、`pion_media_udp_port`、`frontend_bind_host` を指定する。ブラウザー向けの公開先は管理 IP と独立に決める。
- `cluster` は上記の方式と `consul_server_host`、`s3_host`、`auth_agent_server_url` を共有する。子への参加情報には親の管理 IPv4 が入る。親では同居する Consul の内部 DNS を使う。S3 の接続先は Consul から取得し、`s3_host` は提供ホストとの一致確認に使う。
- `features` は[設定一覧](../../../sincromisor-config/internal/schema/fields.go)の `SINCRO_` を除いた小文字名、`overrides` は独自項目も含む変数名を使う。値は文字列に変換される。同じ項目はプリセット、機能設定、詳細設定、アクセス・共通設定、分散時の自動設定の順で後の値を優先する。分散時の `COMPOSE_FILE` と `COMPOSE_PROFILES` は上書きできない。
- 認証情報は `env/secrets.env` に直接設定する。既存の秘密値は再生成時に読み直し、旧形式からも引き継ぐ。共有鍵の未指定分は親で発行する。独自の認証設定も秘密ファイルに置く。接続 URL に鍵を埋め込まない。独自の `SINCRO_ENV_DIR` はプロジェクト内の専用ディレクトリとし、Git とビルド対象から除外する。

## 確認と反映

```sh
./scripts/sincromisor-config render --diff
./scripts/sincromisor-config render
./scripts/sincromisor-config validate
./scripts/sincromisor-config doctor --preflight
docker compose up -d
./scripts/sincromisor-config doctor
```

`--diff` と `--dry-run` はどちらも保存しない。不要なサービスの停止、登録解除は旧設定で実行し、モデルの準備と再作成は変更後に行う。変更のない既存ファイルも生成時には置換する。設定はあらかじめ検査し、一時ファイルからファイルごとに置換する。複数ファイル全体の一括更新ではないため、中断時は再生成して整合性を確認する。

`validate` はモデルと API 名、Flash Attention と KV キャッシュ、同梱推論のバッチサイズ・GPU 層数・待機時間、S3 鍵の文字種、接続先、Passkey、公開アドレス、分散設定を検査する。マニフェストがある場合はファイルとの相違も確認し、最後に `docker compose config --quiet` を実行する。シェルの `COMPOSE_*` と `SINCRO_*` はファイルの値より優先され得るため、検査時と起動時に不要な上書きを外す。

## 診断

`doctor --preflight` は設定検査に加え Docker、容量、GPU と精度、対象モデル・辞書の配置、公開ポート・サブネットの競合、秘密ファイルの権限を確認する。容量は目安で、モデルの完全性や推論の成功は保証しない。

通常の `doctor` は常駐コンテナと初期化処理を区別し、Consul の登録・異常、フロントの IP、bandog とログ配送サービスの状態を調べる。`--distributed` で参加ノードと担当サービスの待受、下流への TCP 到達性、時刻同期の状態を調べる。Consul HTTP は `docker compose exec -T consul-agent` 経由で参照する。外部 LLM・worker の TCP 接続は `--check-external` の指定時だけ試す。

`--json` は検査名 `check`、判定 `status`（`OK`、`WARN`、`FAIL`）、異常時の案内 `action` を持つ配列を出力する。`FAIL` があれば終了コードは 1 になる。自動修復はしない。

## 配布

[ラッパー](../../../scripts/sincromisor-config) は初回に GitHub Releases の Linux amd64 版を取得し、同じリリースの SHA-256 一覧と照合してから `.cache/sincromisor-config/` に保存する。以降はキャッシュを使う。版を固定するときは `SINCROMISOR_CONFIG_VERSION` に履歴タグを設定し、再取得するときは `SINCROMISOR_CONFIG_UPDATE=1` を指定する。キャッシュと取得元は信頼できる状態で管理する。未公開の変更は Go を用意して `./scripts/sincromisor-config --local --help` で確認する。

[月次公開](image-publishing.md) と [分散参加の手順](../../guides/distributed-deployment.md) も参照する。
