# コンテナイメージにリポジトリ関連付けラベルを付与する

## 背景 / 目的

GitHub Packagesで自作イメージとSincromisorリポジトリを関連付けられるよう、通常のComposeビルドでも最終イメージにソースラベルを付与する。

## 完了条件（受け入れ条件）

- [x] AgentServer、ログ監視、Vector、VictoriaLogsのDockerfileの最終ステージに `org.opencontainers.image.source=https://github.com/Sincromisor/Sincromisor` を設定する。
- [x] 全プロファイルの自作イメージ15件のDockerfileに同じラベルがあることを確認する。
- [x] 公開設計を同期し、ソースラベルの欠落を検出する回帰テストを追加する。

## 確認結果

- 配布サンプルの全プロファイルをComposeで展開し、15件の最終ステージのソースラベルが一致することを確認した。
- `node --test scripts/tests/publish-images.test.mjs` は7件すべて成功。
- `npm run tasks:check:structure` は失敗なし。
- 変更したテストと公開設計の整形確認は成功。
- 今回はDockerfileのメタデータ設定の変更であり、実イメージの再ビルド・再公開は未実施。
