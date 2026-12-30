# ![Sincromisor](sincromisor-frontend/public/logo.svg)

Webブラウザーで、かわいいキャラクターになっておしゃべりしたり、キャラクターと会話したりできます。

![Sincromisor](documents/images/sincromisor.jpg)
![配信画面の例](documents/images/sincromisor-example.webp)

## 必要なもの

### サーバー側

x86_64のLinuxサーバーと、NVIDIA GPU、CUDA 13対応ドライバー（580系以降）が必要です。
必要なVRAMは使うモードや会話モデルによって変わります。標準のチャット構成は16 GB級のGPUで、シンクロモードは12 GB級のGPUで動作確認しています。

[Docker Engine](https://docs.docker.com/engine/install/ubuntu/)、[NVIDIA Driver（nvidia-open）](https://www.nvidia.com/en-us/drivers/)、[NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html)をインストールしてください。
モデルやコンテナを初めて取得するときは、インターネット接続も必要です。

### クライアント側

ある程度のGPU性能を備えたPC、スマートフォン、タブレットで利用できます。
マイク、カメラ、Webブラウザーを用意してください。
キャラクターには好きなVRM 1.0モデルを使えるほか、同梱モデルも利用できます。

## 検証済み環境

### サーバー側

| 項目     | シンクロモード   | チャットモード      |
| -------- | ---------------- | ------------------- |
| OS       | Ubuntu 24.04     | Ubuntu 24.04        |
| CPU      | Core i5-12600K   | Core i5-14500       |
| GPU      | RTX 3060（12GB） | RTX 4060 Ti（16GB） |
| メモリー | DDR4-3200 64GB   | DDR5-5600 64GB      |

### クライアント側

Windows 11搭載PC（Ryzen 2500U）、Pixel 6、iPad Air（第3世代）で検証済みです。

## ローカル環境でサーバーを動かす

ソースコードを取得し、リポジトリのルートでサーバーを起動します。

```sh
git clone https://github.com/Sincromisor/Sincromisor.git
cd Sincromisor
cp examples/compose.env .env
cp -rn examples/env ./env
docker compose up
```

同梱の設定で会話に必要なサービスが起動します。
初回はコンテナイメージのビルドと会話・音声認識用モデルのダウンロードを自動で行います。
保存先とサービス間の接続設定も自動で準備され、次回からは保存済みのモデルを再利用します。
各テンプレート（`examples/compose.env` と `examples/env/*.env`）では既定値が `#` でコメントアウトされており、変更したい項目だけ `#` を外して書き換えます。上流更新時は `git pull` 後に `diff -u examples/compose.env .env` と `diff -ru examples/env env` で追加・削除を確認できます。

## ログを検索する

標準構成では、Sincromisorの各サービスのログを自動で収集し、VictoriaLogsに保存します。
ログは[ローカルのログ検索画面](http://127.0.0.1:9428/select/vmui/)で検索できます。

対話本文と音声生成の詳細は、既定で記録されます。
記録の有無は、`env/auth-logging.env`の`SINCRO_LOG_CONVERSATION_ENABLED`と`SINCRO_LOG_SYNTHESIS_ENABLED`でそれぞれ切り替えられます。
設定を反映するには、対象サービスを再作成してください。

詳しくは[ログの保存・検索と記録の切り替え](documents/guides/logging.md)を参照してください。
[停止中のログの回収](documents/guides/logging.md#停止中のログを回収する)と[バックアップ・復元](documents/guides/logging.md#バックアップと復元確認)の手順も記載しています。

## クライアント側の使い方

1. サーバーを起動したPCのブラウザーで[http://localhost:8086/](http://localhost:8086/)を開きます。
2. 会話を楽しむときは「キャラクターと話す」、自分の発話をキャラクターの声で読み上げるときは「キャラクターになる」を選ぶと、会話ページの設定画面が開きます。
3. マイクと、必要に応じてカメラの利用を許可し、使用する機器を選びます。「開始」を押して、マイクに向かって話してください。

360度動画やカメラを使う場合は、トップページの「360度カメラ（実験的）」を開いてください。
「Looking Glass（専用機器が必要）」は[Looking Glass](https://lookingglassfactory.com/looking-glass-portrait)向けの画面です。

会話画面の背景は「画面・保存」で選べます。自分の画像を使う場合や全利用者に背景を配布する場合は、[背景パッケージの作り方と追加手順](documents/guides/scene-packages.md)を参照してください。

## キャラクターを差し替える

キャラクターには[VRM 1.0形式](https://vrm.dev/vrm1/)のモデルを利用できます。
最初の設定ダイアログで、利用したいVRMモデルを選択するか、ドラッグ＆ドロップしてください。
登録したVRMファイルは、ブラウザーのキャッシュに保存されます。サーバーにはアップロードされません。

既定のモデルを変更するには、サーバー上の`sincromisor-frontend/public/characters/default.vrm`を差し替えてください。

## 音声認識の固有名詞辞書を追加する

名前や作品名の読み方を辞書に登録して、音声認識の表記を補正できます。
手順は[固有名詞辞書の利用ガイド](documents/guides/proper-noun-dictionary.md)を参照してください。

## 会話の設定を変える

キャラクターの話し方や指示は、同梱の管理画面で編集できます。
[管理画面の使い方](documents/guides/mastra-studio.md)を参照してください。

## リアルタイム音声翻訳を使う（任意機能）

日本語と英語のリアルタイム音声翻訳を利用できます。翻訳された音声に同期したテロップ表示やキャラクターの口形同期、声色の選択に対応しています。

この機能は既定では無効になっています。利用するには、モデルの利用規約に同意したうえで手動でモデルをダウンロードし、`.env`（`COMPOSE_PROFILES`）と `env/speech.env` の設定を変更して起動してください。
モデルの入手手順やGPUごとの設定目安など、詳しくは[リアルタイム音声翻訳の利用ガイド](documents/guides/realtime-translate.md)を参照してください。

## ユーザー管理とPasskey認証を使う（任意機能）

家族や複数の利用者で使う環境向けに、Passkey（WebAuthn）によるサインインとロール管理（管理者・メンバー・ゲスト）、管理画面からのメンバー招待・家族記憶メンテナンスに対応しています。

この機能は既定では無効（認証なしのローカル起動）です。有効にするには `env/auth-logging.env` の設定を変更し、初回管理者を登録してください。
導入手順や端末紛失時の復旧、LAN での HTTPS 前提など、詳しくは[ユーザー管理とPasskey認証の利用ガイド](documents/guides/passkey-auth.md)を参照してください。

## 別の端末から使う・処理を分散させる

LAN内の別の端末から利用したり、複数のサーバーに処理を分散させたりすることもできます。
[接続先と配置の設定](documents/guides/network-deployment.md)を参照してください。

## OBSで利用する

最新版のOBS Studioを対象としています。対応環境の詳細は[対象ブラウザーとCSS](documents/design/frontend/pages.md#対象ブラウザーとcss)を参照してください。

### カメラ・マイクの利用許可

次のオプションを指定してOBSを起動すると、ブラウザーソースでマイク・カメラを利用できます。

```bat
cd "C:\Program Files\obs-studio\bin\64bit"
obs64.exe --enable-media-stream ^
          --use-fake-ui-for-media-stream ^
          --auto-accept-camera-and-microphone-capture ^
          --autoplay-policy=no-user-gesture-required
```

### キャラクターの制御に利用するカメラ・マイクの設定

Google Chromeの設定を変えると、Chromium Embedded Frameworkにも反映されます。
キャラクターの操作には、OBSの映像入力とは別のカメラを選択してください。

- <chrome://settings/content/camera>
- [chrome://settings/content/microphone](chrome://settings/content/camera)

## 音声認識・合成をコマンドラインで使う

[SincromisorCLI](https://github.com/Sincromisor/SincromisorCLI)を使うと、コマンドラインから音声認識・音声合成を実行できます。
テロップ用のテキストも取得できます。
