# 分散子ノード用Compose分離と音声認識・合成の個別配置に対応する

## 背景 / 目的

分散構成において親ノードだけでなく子ノードでも各ノードが担当する機能を自由に選択し、`docker compose up -d` だけで親クラスターへ参加できるようにする。特に負荷の高い音声認識と音声合成を別々のホストへ分離配置できる必要がある。

現行の Compose 定義には次の制約がある。

- [compose/consul-server.yml](../../../compose/consul-server.yml) の `sincro-consul-server` が `full, analyzer, translate, backend, external` に、`bandog` が `full, backend, external` に属しているため、子ノードで `translate`・`analyzer`・`backend` 等を選ぶと Consul サーバーや監視コンテナが重複起動する。
- `speech-extractor`・`speech-recognizer` / `speech-recognizer-cpu`・`text-processor`・`voice-synthesizer` が `backend` プロファイルへ一括収録されており、音声認識と音声合成を別ホストへ分けて起動できない。
- 音声認識と音声合成を別ホストへ分ける場合、S3 保存や合成キャッシュが有効だとローカル `s3-bootstrap` / `sincro-s3` への `depends_on` が残り、また [compose/s3.yml](../../../compose/s3.yml) の Consul 登録アドレスが `sincro-s3` 固定で [compose/distributed-ports.yml](../../../compose/distributed-ports.yml) に `8333/tcp` 公開がないため別ホストから `SincroS3` へ到達できない。

## 完了条件（受け入れ条件）

- [x] `compose/distributed-member.yml` を追加し、子ノードで `COMPOSE_FILE` へ重ねた際に `sincro-consul-server` と `bandog` が `!override` で無効化され、`translate`・`analyzer`・`backend` 等を選んでも Consul サーバーが重複起動しない。
- [x] `extractor`（`speech-extractor`）、`recognizer`（選択配置に応じた `speech-recognizer` または `speech-recognizer-cpu`）、`processor`（`text-processor`）、`synthesizer`（`voice-synthesizer` および選択エンジンに応じた `sincro-voicevox`・`japanese-analyzer`）の個別プロファイルを追加し、`compose/recognizer-layouts/*.yml`・`compose/synthesizers/*.yml`・`compose/consul-agent.yml`・`compose/log-collector.yml`・`compose/initializer.yml` と整合させる。
- [x] 音声認識ノードと音声合成ノードを S3 ホストから分離できるよう、以下を整備する。
    - `compose/s3.yml` の `consul-s3-registrar` が登録するアドレスを `SINCRO_S3_PUBLIC_BIND_HOST`（既定 `sincro-s3`）で指定でき、`compose/distributed-ports.yml` で `sincro-s3` の TCP `8333` を `SINCRO_CONSUL_PUBLISH_HOST` へ公開する（`seaweed-master` / `volume` / `filer` の `s3-internal-net` 分離は維持する）。
    - S3 を別ホストへ委ねるノード向けにローカル `s3-bootstrap` / `sincro-s3` の `depends_on` を解除するオーバーレイ（例: `compose/distributed-remote-s3.yml`）を用意する。
    - 合成キャッシュ有効時（`compose/storage/cache-all.yml`・`cache-short.yml`）に `sincro-redis` が `synthesizer` プロファイルと同居でき、無認証の Redis を管理ネットワークへ公開しない。
- [x] 既存の単一ホスト標準構成（`full,chat`）、`backend` 一括構成、`chat-lite`、`sincro-lite` の起動対象サービスと既定動作を変更しない。
- [x] `scripts/tests/compose/` に個別プロファイル・子ノードオーバーレイ・S3 分離の構成解決テストを追加し、`examples/env/distributed.env`・[compose.md](../../../documents/design/infrastructure/compose.md)・[distributed-deployment.md](../../../documents/guides/distributed-deployment.md) を同期する。

## 設計判断

- 既存の `full`・`backend` プロファイルは維持し、個別プロファイル（`extractor`・`recognizer`・`processor`・`synthesizer`）を追加する形とすることで既存構成との互換性を保つ。
- 子ノードでの Consul サーバー無効化は、既存の [compose/recognizer-layouts/](../../../compose/recognizer-layouts) と同じ Docker Compose v2.24.4+ の `!override` 機構を用いる。
- `sincro-redis` は音声合成キャッシュ専用のため、別ホスト公開は行わず `synthesizer` ノードと同居させる。`sincro-s3` は認識・合成の双方から参照されるため、管理ネットワーク上の `SINCRO_CONSUL_PUBLISH_HOST:8333` に限って公開し、S3 内部コンポーネントの隔離を維持する。

## スコープ境界

- **本タスクで扱う範囲**:
    - `compose/distributed-member.yml`、別ホスト S3 用オーバーレイ、`compose/distributed-ports.yml`、`compose/s3.yml`、`compose/speech-extractor.yml`、`compose/speech-recognizer.yml`、`compose/speech-recognizer-cpu.yml`、`compose/text-processor.yml`、`compose/voice-synthesizer.yml`、`compose/japanese-analyzer.yml`、`compose/consul-agent.yml`、`compose/log-collector.yml`、`compose/initializer.yml`、`compose/recognizer-layouts/*.yml`、`compose/synthesizers/*.yml`、`compose/storage/*.yml`
    - `examples/env/distributed.env`（`SINCRO_S3_PUBLIC_BIND_HOST` のコメントアウト既定値追加）
    - Compose 構成テスト（`scripts/tests/compose/`）
    - 設計・ガイド同期（`compose.md`、`distributed-deployment.md`、必要に応じて `consul.md`・`storage.md`）
- **今回は行わないこと**:
    - `sincromisor-config` CLI 本体の実装（後続タスクで実施）
    - 複数 Consul サーバーによる高可用化（単一サーバー構成を維持）

## テスト

リポジトリルートで以下を実行する。

```sh
npm run test:infra:compose
node_modules/.bin/prettier --check documents/design/infrastructure/compose.md documents/guides/distributed-deployment.md
```

追加する Compose テストで、子ノードでの `recognizer` 単独、`synthesizer` 単独、`translate` 単独、`rtc` 単独、および既存 `full,chat` / `backend` / `chat-lite` / `sincro-lite` の `docker compose config --format json` 結果を検証する。

## ドキュメント同期の要否

要。新しいプロファイル・オーバーレイ・管理ポート公開（`8333/tcp`）を追加するため、[compose.md](../../../documents/design/infrastructure/compose.md) と [distributed-deployment.md](../../../documents/guides/distributed-deployment.md) を同期する。

## 確認結果

`npm run test:infra:compose` 全39件と変更文書の Prettier 検査が通過した。個別配置、親専用プロファイル、子の重複起動防止、S3 の分離と従来構成を構成解決で確認した。複数ホストの実起動・疎通は未確認。
