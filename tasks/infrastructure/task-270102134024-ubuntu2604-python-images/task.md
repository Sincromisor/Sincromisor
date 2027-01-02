# 音声区間抽出・CPU音声認識・テキスト処理・音声合成の基底をUbuntu 26.04へ移行する

## 背景と目的

Ubuntu 24.04 を直接使う Python サービスのうち、同じ手順で uv と依存パッケージを導入する4サービスを [Ubuntu 公式イメージ](https://hub.docker.com/_/ubuntu)の `ubuntu:26.04`（2027-01-02 にタグを確認）へ移行する。
[配布対象](../../../documents/design/infrastructure/image-publishing.md)は音声合成の派生分を含めて6イメージとなる。

## 変更範囲と完了条件

- [x] [音声区間抽出](../../../Docker/speech-extractor/Dockerfile)、[テキスト処理](../../../Docker/text-processor/Dockerfile)、[CPU音声認識](../../../Docker/speech-recognizer-cpu/Dockerfile)の `runtime`、[音声合成](../../../Docker/voice-synthesizer/Dockerfile)の `synthesis-base` を更新する。Python 3.14、`uv sync --locked`、UID 1001、実行時の `uv run --no-sync` と死活確認用の `curl` を維持する。
- [x] TinyASR の共有ライブラリとモデルをロードでき、音声合成の `voicevox`、`irodori`、`chibi` が共通の新しい基底を継承して各方式の実行資材を利用できる。
- [x] [イメージ棚卸しテスト](../../../scripts/tests/docker-images-audit.test.mjs)の実リポジトリを走査する `refs.includes("ubuntu:24.04")` を新しいタグに合わせる。正規化・分類用の固定入力はそのまま使える。日本語解析専用の段階名の検査は[Mecari の移行](../task-270102134024-ubuntu2604-mecari/task.md)で扱う。

Rust・Node.js の資材作成段階、別サービスの [VOICEVOX Engine](../../../Docker/voicevox/Dockerfile)、ホスト OS の要件、配布名や通信契約は変更しない。

## 確認方法

1. リポジトリルートで `node --test scripts/tests/docker-images-audit.test.mjs` を実行する。
2. [Docker Compose 管理ルール](../../../documents/rules/docker-compose.md)に従い、`SINCRO_RECOGNIZER_LAYOUT=cpu-chat` で `docker compose --profile backend build --pull speech-extractor speech-recognizer-cpu text-processor voice-synthesizer` を実行する。音声合成は `SINCRO_SYNTHESIZER_ENGINE` を既定の `voicevox` と追加の `irodori`、`chibi` に切り替え、追加分は `voice-synthesizer` だけをビルドする。
3. 各実行イメージ内で `/etc/os-release` の `VERSION_ID` が `26.04`、`id -u` が `1001` であることを確認する。抽出は既存のビルド時モデル検査、CPU認識は `TinyASRModel(DEFAULT_MODEL_DIRECTORY)` の生成と解放、テキスト処理と合成は起動スクリプトの読み込みを確認する。合成では `opusenc` と `opusdec`、派生版では同梱の `/opt/irodori/irodori-cpu` または `node` が共有ライブラリ不足なく起動できることも確認する。

## 確認結果

- 対象4サービスと音声合成の派生2方式の計6イメージを Compose でビルドした。全て Ubuntu 26.04、UID 1001 で `curl` と `uv run --no-sync` による Python 3.14 の実行を確認した。棚卸しテストも合格した。
- ネットワークを無効にし、抽出モデルと TinyASR のロード・解放、テキスト処理と音声合成の起動スクリプトの読み込み、Opus ツールの実行を確認した。
- Irodori は単独実行時に uv のキャッシュ作成が失敗したため、[既存の Compose 設定](../../../compose/synthesizers/irodori.yml)どおり `UV_CACHE_DIR` を指定した。Irodori のヘルプ表示と chibi の Node.js 起動・ワーカー構文確認に成功した。検証専用イメージは削除した。
