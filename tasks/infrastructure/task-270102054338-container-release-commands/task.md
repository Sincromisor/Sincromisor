# 全方式のコンテナを npm からビルドして GHCR へ公開する

## 背景と目的

通常の `docker compose build` では起動用のプロファイルと合成方式によって対象が限られる。配布用には全方式を列挙する既存の公開スクリプトを使い、ビルドと公開をそれぞれ npm から実行できるようにする。

## 完了条件

- [x] `npm run re:build-container` でコミット済みの全自作イメージをローカルにビルドし、GHCR には送信しない。
- [x] `npm run re:release-container` で同じ履歴タグを使い、全件を検査してから再ビルドなしで公開する。再ビルド失敗後や別コミットでは以前のタグを自動選択しない。
- [x] 起動時の選択にかかわらず、GPU・CPU 用の音声認識と VOICEVOX・Irodori・Chibi 用の音声合成を含める。

## 変更範囲

ルートの npm スクリプト、公開処理とテスト、[公開設計](../../../documents/design/infrastructure/image-publishing.md)と[ローカルビルド手順](../../../documents/guides/local-build.md)を更新した。全件のビルド成功時だけ Git 管理外に履歴タグを保存し、送信失敗後に同じタグで再開できるようにした。通常起動の Compose 設定と配布タグの規則は維持する。

## 確認結果

- `node --test scripts/tests/publish-images.test.mjs scripts/tests/publish-images-compose.test.mjs` の 9 件が成功した。実 Compose で全方式の列挙を確認し、隔離した npm コマンドと外部コマンドの模擬実行でタグの引き継ぎ、失敗時の停止と再送を確認した。
- `node scripts/publish-images.mjs plan` で自作イメージ 17 件を確認した。変更ファイルの Biome 検査と `npm run tasks:check:structure` が成功した。
- Docker イメージの実ビルドと GHCR への送信・公開後の取得確認は実施していない。
