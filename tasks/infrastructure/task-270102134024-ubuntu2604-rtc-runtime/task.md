# sincro-rtcの実行イメージをUbuntu 26.04へ移行する

## 背景と目的

[sincro-rtc の Dockerfile](../../../Docker/sincro-rtc/Dockerfile) は Debian Bookworm 上で CGO を有効にしてビルドした Go バイナリを Ubuntu 24.04 で実行する。
実行段階を [Ubuntu 公式イメージ](https://hub.docker.com/_/ubuntu)の `ubuntu:26.04` に移行する。
[起動時の版検査](../../../sincromisor-server/sincro-rtc/internal/media/synthdecode/decoder.go)は FFmpeg 6.1 から 8.x までを受け付ける。Ubuntu 26.04 の [amd64 用 FFmpeg](https://packages.ubuntu.com/en/resolute/amd64/ffmpeg) は 8.0.1 系で、この範囲に入る（両配布元を 2027-01-02 に確認）。

## 変更範囲と完了条件

- [ ] `runner` の基底を更新し、UID 1001 で既存バイナリが起動する。CA 証明書、`curl`、`ffmpeg`、`libopus0`、フロントエンド資材と認証用ディレクトリの権限を維持する。
- [ ] 起動時の版検査を通過し、同梱の Opus 音声をデコードできる。[Compose の死活確認](../../../compose/sincro-rtc.yml)が成功する。

Node.js・Go のビルド段階、FFmpeg の許容範囲、通信契約、ホスト OS の要件は変更しない。

## 確認方法

1. [Docker Compose 管理ルール](../../../documents/rules/docker-compose.md)に従い、リポジトリルートで `docker compose --profile rtc build --pull sincro-rtc` を実行する。
2. 作成した実行イメージ内で `/etc/os-release` の `VERSION_ID=26.04` と `id -u` の結果を確認し、`/usr/bin/ffmpeg -v error -i assets/playback/default/voice.opus -ac 1 -ar 48000 -f s16le -` が正常終了して空でない PCM を出力することを確認する。
3. 検証用の Compose 構成で対象を起動し、コンテナ内の `curl -fsS http://127.0.0.1:8001/health/ready` が成功することを確認する。
