# Sincromisor

Webブラウザーで、かわいいキャラクターになっておしゃべりしたり、キャラクターと会話したりできます。

![Sincromisor](documents/images/sincromisor.jpg)
![配信画面の例](documents/images/sincromisor-example.png)

## 必要なもの

### サーバー側

x86_64のLinuxサーバーと、NVIDIA GPU、CUDA 13対応ドライバー（580系以降）が必要です。
必要なVRAMは発話の長さや、同じGPUで動かす会話モデルによって変わります。配布のチャット構成（ParakeetとGemma 4 E2B Q4_0）は16 GB級のGPUで確認しています。同時1発話で70秒の訂正を含む試験では、GPU全体の使用量は最大9,192 MiBでした。[音声認識単体の測定](tasks/multimodal-asr/task-261129021358-compare-nemo-parakeet-asr/task.md)・[チャット構成の測定条件](tasks/multimodal-asr/task-261129024021-parakeet-capacity-decision/task.md)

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
docker compose up
```

Linuxホストでは[journalの保存と読み取りの設定](documents/guides/logging.md#起動前にjournalを準備する)を行ってください。
ログの原本を読み取れない場合、ログ収集の監視結果は異常となります。

同梱の設定で会話に必要なサービスが起動します。
初回はコンテナイメージのビルドと会話・音声認識用モデルのダウンロードを自動で行います。
保存先とサービス間の接続設定も自動で準備され、次回からは保存済みのモデルを再利用します。

## ログを検索する

通常の起動時には、VictoriaLogsと各ホストのログ収集も起動します。
ログは[ローカルのログ検索画面](http://127.0.0.1:9428/select/vmui/)で検索できます。

対話本文と音声生成の詳細は、既定で記録されます。
記録の有無は、`.env`の`SINCRO_LOG_CONVERSATION_ENABLED`と`SINCRO_LOG_SYNTHESIS_ENABLED`でそれぞれ切り替えられます。
設定を反映するには、対象サービスを再作成してください。

詳しくは[ログの保存・検索と記録の切り替え](documents/guides/logging.md)を参照してください。
[停止中のログの回収](documents/guides/logging.md#停止中のログを回収する)と[バックアップ・復元](documents/guides/logging.md#バックアップと復元確認)の手順も記載しています。

## クライアント側の使い方

1. サーバーを起動したPCのブラウザーで[http://localhost:8086/](http://localhost:8086/)を開きます。
2. 会話を楽しむときは「キャラクターと話す」、自分の発話をキャラクターの声で読み上げるときは「キャラクターになる」、リアルタイムに音声翻訳するときは「リアルタイム翻訳」を選び、「この体験をはじめる」を押します。
3. 会話ページでマイク・カメラの利用を許可し、使用する機器を選びます。「開始」を押して、マイクに向かって話してください。

360度動画やカメラを使う場合は、トップページの「360度カメラ（実験的）」を開いてください。
「Looking Glass（専用機器が必要）」は[Looking Glass](https://lookingglassfactory.com/looking-glass-portrait)向けの画面です。

会話画面の背景は「画面・保存」で選べます。自分の画像を使う場合や全利用者に背景を配布する場合は、[背景パッケージの作り方と追加手順](documents/guides/scene-packages.md)を参照してください。

## キャラクターを差し替える

キャラクターには[VRM 1.0形式](https://vrm.dev/vrm1/)のモデルを利用できます。
最初の設定ダイアログで、利用したいVRMモデルを選択するか、ドラッグ＆ドロップしてください。
登録したVRMファイルは、ブラウザーのキャッシュに保存されます。サーバーにはアップロードされません。

既定のモデルを変更するには、サーバー上の`sincromisor-frontend/public/characters/default.vrm`を差し替えてください。

## GPU音声認識モデルを切り替える

新規導入時の既定はDeNA版Parakeetです。既存の `.env` に `SINCRO_RECOGNIZER_MODEL=nemo` がある環境では、引き続きReazonSpeechを使います。切り替えるには、この値を `parakeet` または `nemo` に変更し、`docker compose up -d --build speech-recognizer` で認識サービスを更新してください。切替時は進行中の認識接続が切れます。

ParakeetとReazonSpeechは、確定文の固有名詞辞書補正に対応しています。読みだけでは表記を決められない語には、文脈補強と上位候補の再順位付けを個別に有効にできます。設定は[固有名詞辞書の利用ガイド](documents/guides/proper-noun-dictionary.md)を参照してください。初回取得とオフラインでの準備は[モデルキャッシュ](documents/design/infrastructure/storage.md#モデルキャッシュ)を参照してください。

## 音声認識の固有名詞辞書を追加する

名前や作品名の読み方を辞書に登録できます。
[辞書の追加手順](documents/guides/proper-noun-dictionary.md)を参照してください。

## 会話の設定を変える

キャラクターの話し方や指示は、同梱の管理画面で編集できます。
[管理画面の使い方](documents/guides/mastra-studio.md)を参照してください。

## リアルタイム音声翻訳を使う（任意機能）

既存のチャット・シンクロに加えて、独立プロファイル `translate` を追加するとリアルタイム音声翻訳（`ja2en` / `en2ja` / `ja2ja` / `en2en`）を利用できます。自分の声への追従、同梱プリセット音声、または任意の音声ファイル（先頭 10 秒）による声色選択と、音声に同期した翻訳テロップ・リアルタイム口形同期に対応します。

本番推論モデル（`tencent/LIVoice-Simul-4B`）は利用規約への同意が必要なため、既定の `full,chat` には含めていません。利用する場合は事前にモデルを `volumes/translator-models` へ配置し、`.env` の `COMPOSE_PROFILES` へ `,translate` を追加して起動します。既定の `bf16` では `speech-translator` 単体で約 14.8 GiB の VRAM を消費するため、16 GB 級 GPU でブラウザー描画と併用する場合は `SINCRO_TRANSLATOR_QUANTIZATION=thinker-int4`（約 10 GiB）、12 GB 級 GPU で単独運用する場合は `SINCRO_TRANSLATOR_QUANTIZATION=int4`（約 8 GiB）を `.env` に指定してください。既定では無通信が 300 秒続くとモデル重みをホストメモリ（CPU RAM）へ退避して待機中の VRAM を解放し、次の翻訳セッション開始時に数秒で自動復帰します（ホスト RAM を抑えたい場合や初回復帰待ちをなくしたい場合は `SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS=0` で常駐維持できます）。なお量子化時も含め 16 GB 級 GPU でのチャット構成との同時稼働は対象外のため、`translate` 単独で起動するか 24 GB 級以上の GPU または別 GPU ホストへ分散配置してください。モデルの取得条件・空き容量・起動手順の詳細は [Docker Compose設計](documents/design/infrastructure/compose.md) と [保存領域設計](documents/design/infrastructure/storage.md) を参照してください。

## 別の端末から使う・処理を分散させる

LAN内の別の端末から利用したり、複数のサーバーに処理を分散させたりすることもできます。
[接続先と配置の設定](documents/guides/network-deployment.md)を参照してください。

## OBSで利用する

最新版のOBS Studioを対象とする。ブラウザーソースのCEFを基準とする[対象ブラウザーとCSS](documents/design/frontend/pages.md#対象ブラウザーとcss)を参照する。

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
