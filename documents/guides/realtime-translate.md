# リアルタイム音声翻訳を使う

## 目的と前提

日本語と英語のリアルタイム音声翻訳機能（`translate` モード）を有効にして利用するためのガイドである。
翻訳後の音声に同期したテロップ表示、キャラクターの口形同期、および声色の選択（自分の声への追従、同梱プリセット音声、任意の音声ファイル先頭10秒）に対応する。

この機能は既定構成（`full,chat`）では無効である。使用するモデル（`tencent/LIVoice-Simul-4B`）は利用規約への同意が必要なため、起動時に自動取得せず、利用者が手動でダウンロードして配置する。

次の環境を前提とする。

- Linuxホスト、CUDA 13対応NVIDIAドライバー、NVIDIA Container Toolkit、bfloat16対応GPU
- モデル保存用に約15 GBのディスク空き容量
- GPUメモリーは量子化設定により約8〜15 GiB（目安は後述）

以下のコマンドは、音声翻訳サービスを動かすホストのリポジトリルートで実行する。
詳細な仕様や環境変数の一覧は [基本設定例](../../examples/compose.env)、[音声設定例](../../examples/env/speech.env)、[Docker Compose設計](../design/infrastructure/compose.md#任意の音声翻訳)、[保存領域設計](../design/infrastructure/storage.md#音声翻訳モデル) を参照する。

## 1. モデルをダウンロードして配置する

1. Hugging Face の [tencent/LIVoice-Simul-4B](https://huggingface.co/tencent/LIVoice-Simul-4B) を開き、利用規約を確認して同意する。配布元ライセンスにはEU域内での利用を意図しない旨の条件が含まれるため、事前に確認する。
2. 取得許可のあるアカウントの読み取り用トークンを用意し、リポジトリルートで固定リビジョンを `volumes/translator-models` へダウンロードする。

```sh
uvx --from huggingface-hub hf auth login
uvx --from huggingface-hub hf download tencent/LIVoice-Simul-4B --revision a132ea1882f9787da1471b8dc01e9df801d59fed --local-dir volumes/translator-models
```

ホストに `uvx` が無い場合は、Python 環境へ `pip install huggingface-hub` して `hf auth login` / `hf download` を実行するか、`docker run --rm -it -v "$PWD/volumes/translator-models:/models" python:3.14-slim ...` 等のコンテナ経由で取得する。

3. `volumes/translator-models/config.json` とモデル資材一式が配置されていることを確認する。コンテナは非rootユーザー（UID 1001）で読み取り専用マウントするため、ディレクトリの通過とファイルの読み取り権限を許可する。

認証トークンやモデル重みはGitに含めない。保存先を変更する場合は `env/speech.env` の `SINCRO_TRANSLATOR_MODEL_DIR` を指定する。

## 2. .env と env/speech.env を設定する

### プロファイルを追加する

ルート `.env` の `COMPOSE_PROFILES` に `translate` を追加する。

- 24 GB級以上のGPUでチャット構成と併用する場合: `COMPOSE_PROFILES=full,chat,translate`
- 16 GB級以下のGPUで単一ホストからリアルタイム音声翻訳だけを使う場合（音声認識やLLMを起動しない最小構成）: `COMPOSE_PROFILES=frontend,rtc,translate`
- 分散配置で音声翻訳専用のGPUホストを用意する場合: `COMPOSE_PROFILES=translate`。既存のConsulサーバーを共有するため、起動対象は[分散配置時のCompose手順](../design/infrastructure/compose.md#任意の音声翻訳)に従い明示する。

```dotenv
COMPOSE_PROFILES=full,chat,translate
```

### GPUに応じた量子化方式を選ぶ

既定の `bf16` では `speech-translator` 単体で約14.8 GiBのVRAMを使用する。利用するGPUの容量に合わせて `env/speech.env` の `SINCRO_TRANSLATOR_QUANTIZATION` を指定する（該当行の `#` を外して値を書き換える）。

| GPU容量の目安 | 設定値         | VRAM使用目安（単体） | 用途                                     |
| ------------- | -------------- | -------------------- | ---------------------------------------- |
| 24 GB級以上   | `bf16`（既定） | 約14.8 GiB           | 量子化なし。品質基準・余裕のある環境向け |
| 16 GB級       | `thinker-int8` | 約11.7〜12.1 GiB     | 品質を優先しつつVRAMを抑えたい場合       |
| 16 GB級       | `thinker-int4` | 約9.8〜10.1 GiB      | 16 GB級GPUでブラウザー描画と併用する場合 |
| 12 GB級       | `int4`         | 約7.8〜8.1 GiB       | 12 GB級GPUでの単独運用・余裕優先向け     |

量子化を使用した場合でも、16 GB級GPUでチャット構成（音声認識とLLM）と同時に稼働させる運用は対象外である。16 GB級以下のGPUではチャット構成を止めて `translate` を単独利用するか、24 GB級以上のGPU、または別GPUホストへの分散配置を使う。分散配置の手順は [処理を複数ホストへ分散する](distributed-deployment.md) を参照する。

### 待機中のVRAM解放（任意）

既定では、無通信が300秒続くとモデル重みをホストメモリー（CPU RAM）へ自動退避して待機中のVRAMを解放し、次の翻訳セッション開始時に数秒でGPUへ自動復帰する。
ホストメモリーに余裕がない場合や、セッション開始時の復帰待ちをなくしたい場合は `env/speech.env` で `0` を指定して常駐維持できる。

```dotenv
SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS=0
```

## 3. 起動して確認する

`.env` や `env/speech.env` を変更したらコンテナを作成・起動する（既存の環境へ追加する場合も `restart` ではなく `up -d` を使う）。初回の起動とモデル読み込みには最大3分ほどかかる。

```sh
docker compose up -d
docker compose ps speech-translator
```

既存のConsulサーバーを共有する分散配置では、上の一括起動の代わりに[Composeの翻訳専用ホスト起動対象](../design/infrastructure/compose.md#任意の音声翻訳)を明示して起動する。

`speech-translator` が `healthy` になったら、ブラウザーで `http://localhost:8086/simple-vrm/?talkMode=translate` を開く。または `/simple-vrm/` の起動前設定で「リアルタイム音声翻訳」を選ぶ。翻訳方向と声色を設定して開始する。トップページの入口は「キャラクターと話す」と「キャラクターになる」の2つで、表示したい体験は設定でも変更できる。
対応する翻訳方向は `ja2en`（日→英）、`en2ja`（英→日）、`ja2ja`、`en2en` である。

## うまくいかないとき

| 症状                                   | 確認すること                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 設定に「リアルタイム音声翻訳」が出ない | `COMPOSE_PROFILES` に `translate` が含まれているか、`speech-translator` が `healthy` か、`SINCRO_TRANSLATE_MODE` が `off` でないか確認する |
| コンテナが起動に失敗する               | `volumes/translator-models/config.json` の有無とUID 1001からの読み取り権限を確認する。モデル欠損時は自動取得せず失敗終了する               |
| 起動や推論でVRAM不足になる             | GPU容量に合わせて `SINCRO_TRANSLATOR_QUANTIZATION` を `thinker-int4` または `int4` に変更し、16 GB級GPUではチャット構成と同時稼働しない    |
| 初回接続時に数秒待たされる             | アイドル退避からのGPU復帰動作である。常駐させたい場合は `SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS=0` を指定して再作成する                    |

ログの確認方法は [ログを検索する](logging-search.md) を参照する。
