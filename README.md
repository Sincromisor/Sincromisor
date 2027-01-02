# ![Sincromisor](sincromisor-frontend/public/logo.svg)

Webブラウザーで、かわいいキャラクターになっておしゃべりしたり、キャラクターと会話したりできます。

![Sincromisor](documents/images/sincromisor.jpg)
![配信画面の例](documents/images/sincromisor-example.webp)

## 動作要件

以下は標準構成の要件です。GPU のないサーバーでは、外部の OpenAI 互換 API を使って会話とシンクロの両方を利用できる[軽量チャット構成](#gpu-を使わずに会話とシンクロを使う)や、「キャラクターになる」だけを使う[軽量シンクロ構成](#gpu-を使わずにキャラクターになる)も選べます。

### ハードウェア・ソフトウェア（サーバー側）

| 項目             | 要件・目安                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OS / CPU         | x86_64 Linux（Ubuntu 24.04 検証済み。WSL2 も可）                                                                                                                                                                                                                                                                                                            |
| GPU              | **NVIDIA RTX 30 シリーズ以降（Ampere 世代以降・ネイティブ BF16 対応）**                                                                                                                                                                                                                                                                                     |
| VRAM             | 標準チャット構成（`full,chat`）: 16 GB 級推奨 / シンクロモード単独（`full`）: 12 GB 級                                                                                                                                                                                                                                                                      |
| メモリー / 容量  | RAM 16 GB 以上（64 GB で検証済み） / ディスク空き容量 30 GB 以上（配布イメージ＋初期モデル分）                                                                                                                                                                                                                                                              |
| ドライバー・基盤 | [NVIDIA Driver（nvidia-open 580 系以降 / CUDA 13 対応）](https://www.nvidia.com/en-us/drivers/)、[Docker Engine（公式版・Docker Compose v2.24.4 以降）](https://docs.docker.com/engine/install/ubuntu/)、[NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)（設定・Docker 再起動済み） |

RTX 20 系（BF16 非対応）や 12 GB GPU での調整、NVIDIA Container Toolkit の事前確認は [動作要件の補足と環境別チューニング](documents/guides/requirements-details.md) を参照してください。

### ネットワーク要件

| 利用形態               | 公開・通信要件                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 同一 PC（既定）        | 全公開ポートを `127.0.0.1` に限定（画面 HTTP `8086/tcp`、WebRTC `3479/udp`、管理 `4111`/`9428/tcp`、ログ収集 `24224/tcp`）。内部サブネット `172.28.0.0/16`                                 |
| 初回起動・更新         | `ghcr.io`・Docker Hub・Hugging Face への外向き HTTPS 接続                                                                                                                                  |
| 別端末（LAN / スマホ） | 信頼済み証明書付き HTTPS 終端が必須。`.env` で `SINCRO_PION_PUBLIC_IPV4` と `SINCRO_PION_MEDIA_BIND_HOST` を設定し、`3479/udp` を許可（IPv4/UDP 直接通信、TURN 非対応）                    |
| WSL2（Windows 併用）   | `networkingMode=mirrored` は既定のまま利用可。既定の NAT モードは UDP 3479 のみ WSL2 IP バインドが必要（[手順](documents/guides/remote-access.md#wsl2-から-windows-ブラウザーで使う場合)） |

### クライアント側

PC・スマートフォン・タブレットとマイク（任意でカメラ）、最新の主要ブラウザー（Chromium 150 相当基準）を用意してください。Windows 11 PC・Pixel 6・iPad Air（第 3 世代）で検証済みです。

## サーバーを起動する（クイックスタート）

既定で `ghcr.io/sincromisor` の配布イメージを取得するため、初回にローカルビルドは不要です。リポジトリのルートで次を実行します。

```sh
git clone https://github.com/Sincromisor/Sincromisor.git
cd Sincromisor
cp examples/compose.env .env
mkdir -p env && cp -n examples/env/*.env env/
docker compose up -d
```

### 対話形式で設定する場合

Linux x86_64 環境では、`cd Sincromisor` 以降の手順を次のコマンドに置き換えられます（`curl` と `sha256sum` が必要です）。[設定ツール](documents/design/infrastructure/config-tool.md) が初回に GitHub Releases からバイナリを取得し、チェックサムを照合して実行します。対象の配布版がまだ公開されていない場合は、上の手動手順を使ってください。

```sh
./scripts/sincromisor-config init --preset standard
./scripts/sincromisor-config doctor --preflight
docker compose up -d
./scripts/sincromisor-config doctor
```

既存の設定がある場合は `init` の代わりに `./scripts/sincromisor-config import` を実行し、`./scripts/sincromisor-config render --diff` で差分を確認します。移行後は `sincromisor.yaml` をもとに設定を管理し、たとえば `./scripts/sincromisor-config edit speech` で機能別に変更できます。API キーや共有トークンは `env/secrets.env` に記載してください。複数ホストで使う場合は [設定ツールで親を作成して子を参加させる](documents/guides/distributed-deployment.md#設定ツールで親を作成して子を参加させる) を参照してください。

### 起動を確認する

初回は配布イメージの取得と会話・音声認識用モデルの自動ダウンロードに数分〜十数分かかります。次のコマンドで `bandog` や主要サービスが `healthy` になったことを確認してからブラウザーを開いてください。

```sh
docker compose ps
```

1. サーバーを起動した PC のブラウザーで [http://localhost:8086/](http://localhost:8086/) を開きます。
2. 会話を楽しむときは「キャラクターと話す」、自分の発話をキャラクターの声で読み上げるときは「キャラクターになる」を選びます。
3. マイク（必要に応じてカメラ）の利用を許可し、「開始」を押して話しかけてください。

- **手動設定の変更**: 各テンプレート（`examples/compose.env`・`examples/env/*.env`）の `#` を外して編集し、`restart` ではなく `docker compose up -d` で対象コンテナを再作成します。
- **外部の推論サーバーや OpenAI 互換 API を使う場合**: `.env` で `SINCRO_LLM_ENGINE=external` を選び、`env/chat.env` で接続先 URL とモデル名（必要なら `env/secrets.env` で API キー）を設定します。
- **最新版への更新**: `git pull` 後に `diff -u examples/compose.env .env` と `diff -ru --exclude=secrets.env examples/env env` で設定差分を確認し、`docker compose pull && docker compose up -d` を実行します。

## GPU を使わずに会話とシンクロを使う

GPU のない x86_64 Linux サーバーで、1 人が「キャラクターと話す」と「キャラクターになる」の両方を使える軽量構成（`chat-lite`）です。音声認識には TinyASR、読み上げには **chibi-tts** を使います。会話には別途、OpenAI 互換の Chat Completions とストリーミングに対応した推論サーバーまたは API が必要です。

2 GB 級の VPS では公開イメージを取得して使ってください。ローカルビルドには実行時より多くのメモリが必要です。新規導入時はリポジトリのルートで設定例をコピーします（対話設定ツールを使う場合は `./scripts/sincromisor-config init --preset chat-lite` でも作成できます）。既に `.env` がある場合は上書きせず、[設定例](examples/chat-lite.env)と比較して必要な項目だけ変更してください。

```sh
cp examples/chat-lite.env .env
mkdir -p env && cp -n examples/env/*.env env/
chmod 600 env/secrets.env
```

1. `env/chat.env` で `SINCRO_AGENT_LLM_URL` をベース URL（例 `https://llm.example.org/v1`。同じホストの推論サーバーなら `http://host.docker.internal:<ポート>/v1`）、`SINCRO_AGENT_LLM_MODEL` を接続先のモデル名に設定します。各行の先頭の `#` を外してください。
2. Bearer 認証が必要なら `env/secrets.env` の `SINCRO_AGENT_LLM_API_KEY` を設定します。会話や家族記憶の送信先と利用料金を確認してください。投機的生成・記憶整理・MCP ツールの利用で要求数が増え、思考過程を生成するモデルでは返答が遅くなる場合があります。
3. `docker compose pull && docker compose up -d` で起動し、`docker compose ps` で常駐 9 サービスが `healthy` になったことを確認します（初期化用の `service-initializer` は正常に完了すると終了します）。[画面](http://localhost:8086/) でモードを選び、「開始」を押してください。別端末からは [HTTPS と音声通信用の設定](documents/guides/remote-access.md)が必要です。管理用の Mastra Studio は `127.0.0.1:4111` 限定のまま使ってください。

翻訳・録音保存・合成キャッシュ・会話本文ログは無効です。AgentServer の会話履歴は保存されます。中央ログ基盤は起動しません。ログは `docker compose logs` で確認できます。

同時に接続できるのは 1 人です。ブラウザーを閉じた直後は、通信の復旧に備えて前の接続枠が残ることがあります。接続できない場合は 30 秒ほど待ってから再開してください。

### 軽量チャットの応答時間とメモリの目安

| モード             | 短い挨拶 | 同じ挨拶の 2 回目 | 約 5 秒の発話 | 常駐 9 サービスの最大メモリ |
| ------------------ | -------: | ----------------: | ------------: | --------------------------: |
| キャラクターと話す |   2.2 秒 |            2.0 秒 |        2.3 秒 |         0.94 GiB（962 MiB） |
| キャラクターになる |   1.5 秒 |            1.4 秒 |        1.9 秒 |         0.96 GiB（984 MiB） |

論理 CPU 2 基、コンテナのメモリ上限合計 1,872 MiB、スワップ無効の[ローカル試験](tasks/performance/task-270102182941-chat-lite-validation/task.md)で、発話終了からブラウザーが返却音声を受け取り始めるまでを測りました。チャットは 0.2 秒後に固定応答を返す模擬 API を使いました。実際の待ち時間は通信やモデルの生成速度で変わります。メモリは会話中の測定値で、ホスト OS・ブラウザー・推論先は含みません。VPS 実機や長時間運転での余裕は未測定です。

## GPU を使わずに「キャラクターになる」

GPU のない x86_64 Linux サーバーで、1人で「キャラクターになる」を使うための構成です。音声認識には TinyASR を使います。チャットと翻訳は使えません。録音・認識結果の保存と合成音声のキャッシュは無効です。

新しくセットアップする場合は、リポジトリのルートで以下を実行してください（対話設定ツールを使う場合は `./scripts/sincromisor-config init --preset sincro-lite` でも作成できます）。既に `.env` がある場合は、上書きせずに [軽量構成の設定例](examples/sincro-lite.env) と見比べて変更してください。

配布イメージがまだ公開されていないバージョンを使う場合は、設定ファイルをコピーした後、起動前に `docker compose build` でイメージを作成してください。ビルドには実行時より多くのメモリとディスク容量が必要です。

```sh
cp examples/sincro-lite.env .env
mkdir -p env && cp -n examples/env/*.env env/
docker compose up -d
docker compose ps
```

初期設定はメモリ消費を抑えた **chibi-tts** です。モデルはイメージに含まれています。各サービスが `healthy` になったら、同じ PC で [画面](http://localhost:8086/) を開き、「キャラクターになる」を選んで「開始」を押します。初期化用の `service-initializer` は正常に完了すると終了します。ログは `docker compose logs` で確認できます。VPS など別の端末で動かす場合は、[HTTPS と音声通信用の設定](documents/guides/remote-access.md)も確認してください。

### 応答時間とメモリの目安

応答の速さとメモリの余裕を優先する場合は **chibi-tts** をお勧めします。短い挨拶を 2 回、続いて約 5 秒の文を入力し、発話が終わってからブラウザーに音声が届くまでの時間を測りました。

| 合成方式                                | 短文の初回 | 同じ短文の 2 回目 | 長めの文 | サーバー側のメモリ最大値 |
| --------------------------------------- | ---------: | ----------------: | -------: | -----------------------: |
| chibi-tts                               |     1.3 秒 |            1.4 秒 |   2.1 秒 |                 0.77 GiB |
| Irodori（OS のキャッシュを利用）        |     2.1 秒 |            2.1 秒 |   2.6 秒 |                 1.06 GiB |
| Irodori（モデルをストレージから再読込） |     3.2 秒 |            2.7 秒 |   3.3 秒 |                 1.31 GiB |

全コンテナで論理 CPU 2 基を共有し、メモリ上限の合計を 2 GB 未満にしたローカル試験の概算です。ブラウザーとホスト OS の使用分は含みません。Irodori はモデルの読み直しが増えると応答に時間がかかります。VPS の CPU やストレージ、ネットワークによって結果は変わります。

### Irodori に切り替える

音質を優先する場合は、`.env` の `SINCRO_SYNTHESIZER_ENGINE` を `irodori` に変更します。配布前のバージョンでは、次の手順に進む前に `docker compose build voice-synthesizer` を実行してください。[モデルの利用条件](documents/design/infrastructure/storage.md#irodoriのモデル)を確認し、モデル用に約 1.7 GB の空き容量を確保してください。初回だけ、次のコマンドでモデルを準備します。

```sh
mkdir -p volumes/irodori-cache
docker compose run --rm --no-deps --user "$(id -u):$(id -g)" \
  -v "$PWD/volumes/irodori-cache:/opt/irodori-cache:rw" \
  voice-synthesizer /opt/irodori/irodori-cpu pull irodori-tts-v5-mf:q8_0 fast-24k
```

`docker compose up -d` で変更を反映し、ブラウザーで接続し直してください。

## 機能・運用ガイド

- **環境・接続・配置**
    - [動作要件の補足と環境別チューニング](documents/guides/requirements-details.md) — 12 GB / BF16 非対応 GPU 調整、SSH トンネル、ポート・サブネット競合回避
    - [サーバー1台を別端末・WSL2から使う](documents/guides/remote-access.md) — LAN・スマホ向け HTTPS 終端、メディア UDP、WSL2 NAT モード対応
    - [処理を複数ホストへ分散する](documents/guides/distributed-deployment.md) — RTC・音声認識・音声合成・LLM などの複数ホスト分離配置と設定ツールによる参加手順
    - [ソースを改変してローカルで再ビルドする](documents/guides/local-build.md) — `docker compose build` によるローカルビルドと反映手順
- **キャラクター・会話・音声のカスタマイズ**
    - [キャラクター（VRM 1.0）を差し替える](documents/guides/custom-vrm.md) — ブラウザー登録と、再ビルド不要のサーバー既定モデル差し替え
    - [Mastra Studio で会話の設定を変える](documents/guides/mastra-studio.md) — キャラクターの話し方・指示の編集
    - [音声認識の固有名詞辞書を追加する](documents/guides/proper-noun-dictionary.md) — 名前や専門用語の認識表記補正
    - [静止画1枚で背景を作って会話画面に追加する](documents/guides/scene-background-image.md) / [窓のある部屋パッケージを作る](documents/guides/scene-room-package.md) / [管理者が背景を全利用者へ配布する](documents/guides/scene-admin-distribution.md)
    - [リアルタイム音声翻訳を使う（任意機能）](documents/guides/realtime-translate.md) — 日英リアルタイム音声翻訳
- **認証・ログ・外部連携**
    - [Passkey 認証の導入とメンバー招待](documents/guides/passkey-setup.md) / [Passkey 認証の復旧と運用](documents/guides/passkey-recovery.md) — 複数利用者向け認証・ロール管理・家族記憶
    - [ログを検索する](documents/guides/logging-search.md) / [ログ記録のプライバシー設定と保持期間](documents/guides/logging-privacy.md) / [ログを使った障害切り分け](documents/guides/logging-troubleshooting.md) / [ログの回収とバックアップ・復元](documents/guides/logging-backup.md)
    - [OBS Studio で利用する](documents/guides/obs-studio.md) — ブラウザーソース向け起動オプションと機器設定
    - [SincromisorCLI](https://github.com/Sincromisor/SincromisorCLI) — コマンドラインから音声認識・音声合成・テロップ取得を実行
