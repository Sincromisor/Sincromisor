# 日本語解析とMecari単体ビルダーをUbuntu 26.04へ移行する

## 背景と目的

[日本語解析の Dockerfile](../../../Docker/japanese-analyzer/Dockerfile) と [Mecari 単体ビルダー](../../../sincromisor-server/japanese-analyzer/native/mecari_worker/Dockerfile.builder)は Ubuntu 24.04 と `apt.llvm.org/noble` を使う。両経路で同じツールチェーンを使い、Ubuntu 26.04 に移行する。
Ubuntu 26.04 の [LLVM 22 パッケージ一覧](https://packages.ubuntu.com/source/resolute/devel/llvm-toolchain-22)には `clang-22`、`libc++-22-dev`、`libc++abi-22-dev`、`lld-22` がある。[glibc](https://packages.ubuntu.com/en/resolute/amd64/libc6) は 2.43 系になる（2027-01-02 参照）。

## 変更範囲と完了条件

- [x] サービスの `mecari-builder` と `runtime`、単体の `builder` を `ubuntu:26.04` にそろえる。両ビルダーで Ubuntu の配布パッケージから LLVM 22 を導入し、Noble 向けのリポジトリと専用鍵の追加処理を除く。Mecari の固定コミット、Bazelisk の検証、モデルのハッシュ検証を維持する。
- [x] どちらの経路でも `libc++` と `libc++abi` を静的リンクしたワーカーを生成し、追加の Clang ランタイムなしで日本語を解析できる。サービスでは UID 1001 で同梱モデルを使える。
- [x] [棚卸しテスト](../../../scripts/tests/docker-images-audit.test.mjs)の日本語解析専用の2段階の期待値、[単体ビルドスクリプト](../../../sincromisor-server/japanese-analyzer/native/mecari_worker/build_worker.sh)と Dockerfile のコメント、[帰属表記](../../../sincromisor-server/assets/3rd_party/mecari/THIRD_PARTY_NOTICES)のビルダー情報、[Mecari 設計](../../../documents/design/backend/services/japanese-analyzer-mecari.md)を同期する。単体バイナリの glibc 要件は実際に要求するシンボル版に基づいて記載し、ビルダーの版から推定しない。

解析結果の仕様、モデル、ライセンス本文、ホスト OS の要件は変更しない。

## 確認方法

1. リポジトリルートで `node --test scripts/tests/docker-images-audit.test.mjs` を実行する。[Docker Compose 管理ルール](../../../documents/rules/docker-compose.md)に従い、`docker compose --profile analyzer build --pull japanese-analyzer` と設計文書の `build_worker.sh` による単体出力を確認する。
2. 両バイナリを `readelf --version-info` と `ldd` で調べ、要求する glibc の版、実行環境での依存欠落の有無、動的な `libc++`・`libc++abi` への依存がないことを確認する。
3. Ubuntu 26.04 の実行イメージで、同梱版と単体出力をそれぞれ設計文書の `python -m japanese_analyzer.mecari` に渡す。同梱モデルで「東京へ行きますか？」をオフライン解析し、発音とアクセントが返ることを確認する。

## 確認結果

- Ubuntu 26.04 の標準 LLVM 22 で Compose と単体のビルドに成功した。帰属表記更新後にサービスを再ビルドし、同梱資料を確認した。
- 両ワーカーはバイト単位で一致し、要求する最大シンボル版は `GLIBC_2.38` だった。実行先の `ldd` で未解決の依存や `libc++`・`libc++abi` の動的参照はなかった。
- UID 1001、ネットワーク無効で両ワーカーが「東京へ行きますか？」の発音とアクセントを返した。棚卸しテストと ShellCheck に合格し、検証専用イメージを削除した。
