# ソースを改変してローカルで再ビルドする

## 目的と前提

既定では `ghcr.io/sincromisor` の配布イメージを使うため、通常デプロイにローカルビルドは不要である。ソースコードや Dockerfile を改変して手元でビルド・反映したい場合だけ、この手順を使う。

GHCR への配布用には、リポジトリルートで `npm run re:build-container`、`npm run re:release-container` の順に実行する。起動設定にかかわらず、コミット済みのソースから音声認識・音声合成の全方式を含む自作イメージを作る。認証と再開方法は[コンテナイメージの公開](../design/infrastructure/image-publishing.md)を参照する。

## ビルドと反映

リポジトリルートで `docker compose build` を実行してから `docker compose up -d` で反映する。全自作サービスは `pull_policy: missing` のため、ローカルでビルドしたタグは次回の `up -d` で上書き pull されない。

変更したサービスだけ再ビルドする例:

```sh
docker compose build sincro-frontend
docker compose up -d sincro-frontend
```

選択プロファイルの自作サービスをすべて再ビルドする例:

```sh
docker compose build
docker compose up -d
```

配布イメージへ戻す場合は `docker compose pull --policy always && docker compose up -d` を実行する。

## ローカルビルド時の前提と注意点

- Docker BuildKit / Buildx が有効な Docker Engine を使用する（各 Dockerfile が `COPY --parents` やキャッシュマウントを使用する）。
- 全サービスの一括ビルドでは C++（Mecari / Bazel）・Node.js・Go・Python（CUDA 含む）をビルドするため、十分な空きディスク容量（目安 40 GB 以上）とメモリー（並列ビルド時の負荷に注意）を確保する。メモリーに余裕がない場合は対象サービスを 1 つずつ指定してビルドする。
- ローカルイメージやビルドキャッシュの棚卸しには `npm run images:audit` を利用できる。
