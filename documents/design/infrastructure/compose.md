# インフラ: Docker Compose

## 要約

- Docker Composeは各ホストのサービス配置を定義する。複数ホスト運用ではホストごとのプロファイルとConsulエージェントを維持する。
- `.env`・`env/*.env`、Docker Composeサービス、Pion / フロントエンド設定の3点を常に整合させる。
- `full` / `rtc`プロファイルはPion版 `sincro-rtc`を起動する。

[配備設定ツール](config-tool.md) の `./scripts/sincromisor-config init` で初期設定を作成できる。分散親は `init --preset primary`、子は `join` を使う。生成した設定で `doctor --preflight` を実行し、起動後は `doctor`（分散時は `doctor --distributed`）で確認する。手書き設定のままでも診断できる。

利用者向けの接続・配置は[別端末・WSL2利用](../../guides/remote-access.md)および[複数ホスト分散配置](../../guides/distributed-deployment.md)を参照する。

## 単一ホストでの軽量シンクロ

[軽量構成の設定例](../../../examples/sincro-lite.env) は `compose.yml` に [軽量構成](../../../compose/sincro-lite.yml) を重ね、`sincro-lite` だけを指定する。通常のホスト役割とは併用しない。公開ポートと認証用の初期化は標準構成と共通で、Consul のサーバーとエージェントも同じホストに置く。サービスごとの死活確認と [ローカルログ](logging.md) を使い、中央ログ基盤や bandog は起動しない。

`cpu-sincro` で同時接続数を 1 にし、Silero と Smart Turn で発話を区切り、TinyASR を 1 スレッド・ビーム幅 1 で動かす。句読点分割とローカル合成を組み合わせ、認識保存・合成キャッシュ・翻訳を無効にする。モデル選択は `chibi` または `irodori` とする。設定例と起動方法は [利用者向け案内](../../../README.md#gpu-を使わずにキャラクターになる) を参照する。

## 単一ホストでの軽量チャット

[設定例](../../../examples/chat-lite.env) で [追加ファイル](../../../compose/chat-lite.yml) と `chat-lite` プロファイルを選ぶ。軽量シンクロと同じ初期化 1 件、常駐 8 件に AgentServer を追加し、認識器配置 `SINCRO_RECOGNIZER_LAYOUT=cpu-all` と外部推論基盤 `SINCRO_LLM_ENGINE=external` を使う。認識は 1 スレッド・ビーム幅 1、句読点分割、同時 1 接続、翻訳・録音保存・合成キャッシュは無効とする。2 GB 級では公開イメージの取得を前提に chibi-tts を推奨する。[接続設定と起動手順](../../../README.md#gpu-を使わずに会話とシンクロを使う)を参照する。

TextProcessor は `http://agent-server:4111` に直接接続する。中央ログ基盤・bandog・Consul のチャット登録は起動しない。Studio は `127.0.0.1:4111` 限定とする。`SINCRO_AGENT_NODE_OPTIONS` で Node.js の設定を変更できる。既定の `--max-old-space-size=256` は V8 の旧世代ヒープを制限し、プロセス全体のメモリ使用量はこれを超え得る。

## 合成エンジンを選ぶ

ルートの `.env` にある `SINCRO_SYNTHESIZER_ENGINE` を変更する。既定の `voicevox` は VOICEVOX と日本語解析を起動する。`chibi` は読みと合成のモデルを専用イメージに含む。`irodori` は [事前に準備したモデル](storage.md#irodoriのモデル) を読み取り専用で使う。追加方式ではどちらも合成サービス内の子プロセスで読み上げる。独立した解析サービスが必要な場合だけ `analyzer` プロファイルを指定する。

[合成条件](../backend/services/voice-synthesizer.md) は `env/speech.env` で調整する。変更前に不要になるサービスを停止し、変更後に `docker compose up -d` で再作成してから、ブラウザーで接続を開始し直す。ソースから作成する場合は、選択後に `docker compose build voice-synthesizer` を実行する。

## 録音と合成音声の保存先を選ぶ

起動するサービスが変わるため、`SINCRO_RECOGNIZER_STORAGE` と `SINCRO_SYNTHESIZER_CACHE_POLICY` はルートの `.env` で指定する。以前の機能別設定から値を移す場合も同じ場所を使う。合成キャッシュを `off` にすると Redis を省き、認識保存も `off` または `local` にすると SeaweedFS とその初期化・登録を省く。明示的な `s3` プロファイルでは単独起動できる。保存を無効にしたサービスには S3 の認証情報を渡さない。切替前のコンテナは自動停止しないため、不要な保存サービスは切替前の設定で停止しておく。既存データは削除しない。

## ローカル起動の原則

利用者がプロジェクトやLLMの知識を持つことを前提にしない。
配布用の設定を置いた後は `docker compose up`だけで起動し、同じホストの
`http://localhost:8086/`から会話できる構成にする。
READMEは起動と利用できる機能を案内し、内部のモデル形式や追加ファイルの選別を利用者に要求しない。

- 手順の入口は[README](../../../README.md#サーバーを起動するクイックスタート)。`examples/compose.env`をルートの `.env`へ、`examples/env/*.env`を `env/`へコピーする。同じホストでは設定編集を要しない。
- 分割設定は1変数1ファイルで管理し、既定値の正本は `compose.yml` / `compose/*.yml` に置く。テンプレート（`examples/compose.env`・`examples/env/*.env`）では最小限の有効行（`COMPOSE_PROFILES`・`COMPOSE_FILE`）以外を `# KEY=default` でコメントアウトし、変更したい項目だけ `#` を外して上書きする。
- ルート `compose.yml` は `include[].env_file` で `${SINCRO_ENV_DIR:-env}/` 配下の6ファイル（`chat.env`、`speech.env`、`auth-logging.env`、`secrets.env`、`distributed.env`、`advanced.env`）を読み込む。ルート `.env` は Compose 仕様により自動継承され `env/*.env` より優先されるため、既存の単一 `.env` を持つ環境でも `cp -rn examples/env ./env` 後に段階移行できる。
- 上流更新時は `git pull` 後に `diff -u examples/compose.env .env` および `diff -ru examples/env env` で追加・削除とローカル差分を確認する。配布 Compose が参照しない項目やコンテナ内待受・固定パス等の内部固定項目はテンプレートへ載せず、`compose/*.yml` の既定値（必要時は環境変数で上書き可能）として維持する。
- 既定プロファイルは `full,chat`。ブラウザーの初期モードである `chat`に必要なAgentServerとLLMも起動する。
- Pionの広告IPv4は `127.0.0.1`、外部STUNは空欄とする。別端末の利用時だけ到達可能な広告先を指定する。
- 保存先と認証情報は初期化コンテナが準備する。モデルの保存と再利用は[保存領域](storage.md)を参照する。
- `text-processor`は `http://agent-server:4111`へ接続する。起動スクリプトが未指定のトークンを専用ボリュームから読み、既存の環境変数として渡す。

## プロファイルの選択

`examples/compose.env`は `COMPOSE_PROFILES=full,chat`を設定する。ルートの `.env`に同じ設定を置くと、
通常は `docker compose up -d`だけで全サービスを起動できる。既存の `.env`には必要に応じて追記する。
この変数はCompose自身が読むため、サービスコンテナの環境変数には渡さない。

複数ホスト運用では、そのホストが担当するプロファイルを `.env`に設定する。
一時的な選択変更は `COMPOSE_PROFILES=backend docker compose config --services`のように環境変数を上書きし、
対象を確認してから起動する。`COMPOSE_PROFILES`が空でプロファイルも指定しなければ、起動対象は0件となる。
`--profile`と環境変数の併用時の選択範囲は、起動前に `config --services`で確認する。

## 日本語解析サービス

[日本語解析サービス](../backend/services/japanese-analyzer.md)は標準プロファイル（`full`、`backend`）へ組み込まれており、単一ホスト既定の `COMPOSE_PROFILES=full,chat` でも自動でビルド・起動される。単独検証用に `analyzer` プロファイルも維持している。ホストに解析ポートは公開せず（分散配置の `compose/distributed.yml` では管理IPv4のTCP 8008を公開）、`voice-synthesizer` は既定の `SINCRO_SYNTHESIZER_QUERY_SOURCE=japanese_analyzer` でConsul上の正常な `JapaneseAnalyzer` を利用する。

`Docker/japanese-analyzer/Dockerfile` はマルチステージビルドで [固定版のMecariワーカーと検証済みモデル](../backend/services/japanese-analyzer-mecari.md) およびライセンス帰属資料を自動準備し、実行イメージ（UID 1001）の `/opt/sincromisor/mecari/` へ同梱する。ビルダーの Clang 22 / Bazel 9 は最終イメージへ残さないため、利用者は手動ビルドやホスト側 `volumes/mecari` の事前配置なしに `docker compose up` だけで `SINCRO_ANALYZER_MODE=mecari` を利用できる。

- **既定の解析設定**: `SINCRO_ANALYZER_MODE=mecari`、`SINCRO_ANALYZER_MECARI_WORKER=/opt/sincromisor/mecari/mecari_worker`、`SINCRO_ANALYZER_MECARI_MODEL=/opt/sincromisor/mecari/mecari_prons_pitch.bin`、`SINCRO_ANALYZER_NORMALIZATION_RULES=true`。固有名詞辞書は任意で、`volumes/proper-noun-dictionaries/` へ配置したCSVを `SINCRO_ANALYZER_PROPER_NOUN_DICTIONARY` で指定する（[保存先と権限](storage.md#日本語解析のモデルと辞書)）。
- **切替と退路**: VOICEVOX標準＋前処理へ切り替える場合は `env/advanced.env` で `SINCRO_ANALYZER_MODE=voicevox` を指定する。外部ビルドや別モデルへ差し替える場合は、対象ファイルをマウントしたうえで `SINCRO_ANALYZER_MECARI_WORKER` / `SINCRO_ANALYZER_MECARI_MODEL` を上書きする。`voice-synthesizer` をVOICEVOX直接接続へ戻す場合は `env/advanced.env` で `SINCRO_SYNTHESIZER_QUERY_SOURCE=direct` を指定してコンテナを再作成する。直接接続への切替や解析一時停止を妨げないため、`voice-synthesizer` の `depends_on` には含めず、Consul探索と障害時代替で連携する。
- **起動猶予と死活確認**: モデル未準備時の503は失敗扱いで、起動猶予は読込み上限30秒を含む40秒。設定・辞書の変更後は `docker compose up -d --no-deps --force-recreate --wait japanese-analyzer` で再作成する。

単独検証の例（リポジトリルート）。

```sh
docker compose --profile analyzer config --quiet
docker compose --profile analyzer config --services
docker compose --profile analyzer up -d --wait
docker compose --profile analyzer exec japanese-analyzer curl -fsS http://127.0.0.1:8008/api/v1/JapaneseAnalyzer/statuses
docker compose --profile analyzer exec japanese-analyzer curl -fsi -H 'Content-Type: application/json' -d '{"text":"東京へ行きますか？","style_id":0}' http://127.0.0.1:8008/api/v1/JapaneseAnalyzer/voicevox/audio_query
```

## 任意の音声翻訳

[音声翻訳サービス](../backend/services/speech-translator.md)は独立した `translate` プロファイルで起動する。既定の `full,chat` と `backend` には含めない。会話と併用する場合は `.env` の `COMPOSE_PROFILES` に `,translate` を追記する。利用者向けの導入手順は [リアルタイム音声翻訳の利用ガイド](../../guides/realtime-translate.md) を参照する。
単一ホストで単独選択する場合の起動対象は翻訳サービス、共有 `consul-agent`、Consulサーバー、ログ収集4サービスである。bandogの必須監視対象にも含めない。

実推論では [モデルを事前配置](storage.md#音声翻訳モデル)し、Linux、CUDA 13対応のNVIDIAドライバーとContainer Toolkit、bfloat16対応GPUを用意する。GPUメモリーの目安は保存領域の説明を参照し、既存の認識器・LLMとの同時稼働分を確保する。
コンテナは `speech-translator-cuda` 依存グループでビルドし、既定の `SINCRO_TRANSLATOR_ENGINE=livoice`、`SINCRO_TRANSLATOR_QUANTIZATION=bf16`、およびアイドル時CPU退避 `SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS=300`（`0` で常駐維持。無通信時にモデル本体と声码器をホストRAMへ退避してVRAMを解放し、次セッション開始時に数秒で自動復帰する。ホストRAMにモデル分が必要で、PyTorchのCUDAコンテキスト数百MiBは残存する）で起動する。16 GB級GPUでブラウザー描画と併用する場合は `thinker-int4`（品質優先で省VRAM化する場合は `thinker-int8`）、12 GB級GPUで単独運用する場合は `int4` を `env/speech.env` の `SINCRO_TRANSLATOR_QUANTIZATION` に指定してコンテナを再作成する。モデルは読み取り専用でマウントする。

リポジトリのルートで起動対象と準備完了を確認する。

```sh
COMPOSE_PROFILES=translate docker compose config --quiet
COMPOSE_PROFILES=translate docker compose config --services
COMPOSE_PROFILES=translate docker compose up -d --wait
docker compose --profile translate exec speech-translator curl -fsS http://127.0.0.1:8009/api/v1/SpeechTranslator/statuses
```

死活確認の起動猶予は180秒とする。HTTP 200と [Consulの正常登録](consul.md#音声翻訳の登録と探索)を確認する。
`sincro-rtc` の `SINCRO_TRANSLATE_MODE` は既定の `auto` で正常な翻訳サービスを探索し、利用できる場合に翻訳モードを提供する。明示的に無効化する場合は `off`、常に提供する場合は `on` を指定してRTCを再作成する。

疑似エンジンでの軽量検証は `SINCRO_TRANSLATOR_ENGINE=fake` とビルド引数 `SINCRO_TRANSLATOR_UV_GROUP=speech-translator` を使用する。モデルは不要だが、配布ComposeはGPUを予約するためGPU対応の実行環境を使う。実推論へ切り替えるときは両設定を既定値へ戻して再ビルド・再作成する。

分散した翻訳専用ホストは `translate` を選択して子ノード用の追加ファイルを重ねる。翻訳サービスの登録先をホストの管理IPv4（`SINCRO_TRANSLATOR_PUBLIC_BIND_HOST`）と公開ポート8009に設定する。共有 `consul-agent` は [8311のLAN gossip](consul.md#複数ホストの接続設定) を利用する。

## 認識器の配置

`SINCRO_SYNTHESIZER_ENGINE` を RTC の起動時に渡す。通常会話の口形同期は `voicevox`（既定）でモーラ、`irodori` と `chibi` で受信音声を使う。変更時は RTC と合成サービスを再作成してから接続を開始し直す。

`SINCRO_RECOGNIZER_LAYOUT`を起動対象、Goの新規・再接続先、提供する会話モード、bandogの監視対象に共通で使う。未指定時は`current`とする。

| 配置         | 起動する認識器 | chat       | sincro     |
| ------------ | -------------- | ---------- | ---------- |
| `current`    | NeMo           | NeMo       | NeMo       |
| `cpu-chat`   | CPU            | CPU        | 提供しない |
| `cpu-sincro` | CPU            | 提供しない | CPU        |
| `cpu-all`    | CPU            | CPU        | CPU        |

GPU負荷を抑える構成の選び方として、GPU認識器を使う `current` では `SINCRO_RECOGNIZER_PARTIAL_MODE`（既定 `throttled`、CPU余力があれば `cpu`、最大追従は `gpu`）とアイドル時CPU退避でGPU負荷を調整する。`chat` のみでGPU認識器を起動しない場合は `cpu-chat` を選ぶ。 シンクロ専用の単一ホストでは `cpu-sincro` と `COMPOSE_PROFILES=full` を組み合わせ、チャット用のAgentServerとLLMを起動しない。

ルートの`include.path`が各サービス定義と`compose/recognizer-layouts/<配置>.yml`を順に結合する。
配置ファイルは`!override`で認識器のプロファイルを置換する。
非選択のサービスは内部用`recognizer-disabled`だけに属し、`full`・`backend`・`recognizer` から起動・ビルドされない。
各定義を保持するため、`compose/distributed.yml`の公開ポート設定を重ねてもサービス定義が欠けない。
未知の配置は対応するファイルがなく構成解決に失敗する。
この結合には`!override`対応のDocker Compose 2.24.4以降を使う（[公式の結合仕様](https://docs.docker.com/reference/compose-file/merge/)）。

ホストの役割を指定する既存の`COMPOSE_PROFILES`は維持する。配置専用の追加プロファイル指定は不要で、
抽出・合成・保存・初期化・ログ収集の選択は変わらない。チャットには引き続き`chat`も指定する。
配置を変更するときは旧配置で不要になる認識器を停止してから新配置を起動する。
プロファイル変更だけでは既に動いている旧サービスは停止しない。モデル保存領域の削除は不要である。

CPU単独サービスはTinyASRを使用し、`SpeechRecognizerCPU`として共有 `consul-agent` へ登録する。
`SINCRO_CPU_RECOGNIZER_THREADS` と `SINCRO_CPU_RECOGNIZER_BEAM_SIZE`（各既定1）で推論スレッド数と確定時探索幅を調整する。内部待受は8003、分散時のホスト公開は8006で、
NeMoの8003と競合しない。`SINCRO_CPU_RECOGNIZER_HOST/PORT`をサービス内の共通待受設定へ渡し、
`SINCRO_CPU_RECOGNIZER_PUBLIC_BIND_HOST/PORT`にはGoとConsulから到達できる登録先を指定する。
分散時は管理IPv4と8006を使う。固定モデルはイメージに含め、空のモデル用ボリュームを重ねない。
辞書、録音保存、S3認証は共通設定を使う。CPUにはGPUの予約を付けない。

## チャット用LLM

ルートの `.env` で `SINCRO_LLM_ENGINE` を選ぶ。既定の [llama](../../../compose/llm/llama.yml) は同梱モデルを使う。[external](../../../compose/llm/external.yml) は `chat` から同梱推論サーバーとモデル取得を外し、AgentServer から OpenAI 互換 API の Chat Completions を呼び出す。認識・合成側の GPU 要件は独立している。分散時は監視側も含めて同じ値にする。

`external` では `env/chat.env` の `SINCRO_AGENT_LLM_URL`（例 `http://host.docker.internal:8080/v1`）と `SINCRO_AGENT_LLM_MODEL` を接続先に合わせる。同一ホストの場合はコンテナから到達できるアドレスで待ち受ける。認証が必要なら `env/secrets.env` に `SINCRO_AGENT_LLM_API_KEY` を指定する。会話用キーを渡すコンテナは AgentServer だけである。[記憶統合時の継承条件](../backend/services/agent-server.md)と送信先を確認する。投機的生成、家族記憶の統合、MCP ツール往復で要求数や課金が増え得る。思考過程を生成するモデルは初回返答が遅くなることがある。

同梱から切り替えるときは、設定変更前に `docker compose stop consul-chat-registrar llama-server` で登録の更新と推論を止める。登録を永続化している場合はそのホストで `docker compose exec consul-agent consul services deregister -id=llama-server` を実行し、設定変更後に `docker compose up -d` で再作成する。同梱へ戻すときは URL・モデル名・キーを同梱用に戻す。

### 同梱モデル

`compose/llama-server.yml`は `chat`専用で、`full` / `backend` / `rtc`単独の起動範囲を増やさない。
`full,chat`を選ぶと既存サービスにLLMとAgentServerを加え、TextProcessorのchat入口がMastraへ接続する。
内部待受は `0.0.0.0:8080`、OpenAI互換URLは `http://llama-server:8080/v1`、
既定のモデル識別子は `gemma-4-E2B-it`。ホストへポートを公開しない。

公式CUDA 13チャネルイメージ（`ghcr.io/ggml-org/llama.cpp:server-cuda13`）と推論設定の正本は `compose/llama-server.yml` である。`examples/env/advanced.env` の `SINCRO_LLAMA_IMAGE` はコメントアウトされた任意上書き項目とし、既存 `.env` に旧ダイジェスト値が残っている場合は削除または空欄へ戻して既定チャネルへ追随させる。更新時は `docker compose pull` の前に現用イメージIDを控え、更新後の `/health` と最小推論を確認する。
NVIDIA GPUを1台予約し、`SINCRO_LLAMA_GPU_LAYERS`（既定 `99` で全層GPU配置、`0` でCPU実行、中間値で部分オフロード）で層配置を制御する（ComposeのGPU予約自体は維持する）。既定ではFlash Attention（`SINCRO_LLAMA_FLASH_ATTN=on`）、KVキャッシュ量子化（`SINCRO_LLAMA_CACHE_TYPE_K=q8_0` / `SINCRO_LLAMA_CACHE_TYPE_V=q8_0`）、音声対話向けのバッチ設定（`SINCRO_LLAMA_BATCH_SIZE=512` / `SINCRO_LLAMA_UBATCH_SIZE=256`）、アイドル時のVRAM解放（`SINCRO_LLAMA_SLEEP_IDLE_SECONDS=300`、0で常駐維持・上限86400秒）を有効にし、極小VRAM環境向けには `SINCRO_LLAMA_NO_KV_OFFLOAD=true`（既定 `false`）でKVキャッシュをCPUへ逃がせる。アイドルスリープ中はモデル重みとKVキャッシュのVRAMを解放しつつ `/health` はHTTP 200を返し続け（ヘルスチェックの定期実行では起床しない）、次の推論要求で自動復帰する（復帰時はモデル再読込みのためE2Bで約1〜2秒程度の初回遅延が生じる）。Flash Attentionを `off` にする場合は `SINCRO_LLAMA_CACHE_TYPE_V` を `f16` 等の非量子化型へ合わせる必要がある。不正値および非互換な組み合わせは `Docker/logging/start-llama.sh` が起動前に明示エラーで拒否する。CPU側は6スレッド、4096トークン・1スロットとする。音声認識とGPUメモリーを共有するため、同時稼働時の容量を確保する。ツール呼出しにはGGUF内のJinjaテンプレートを使い、
`--reasoning off`で思考生成を無効にする。`SINCRO_LLAMA_*`は `env/chat.env`（モデル・スリープ）および `env/advanced.env`（詳細推論設定）からコマンドとマウントへ渡す。
イメージ内の `curl --fail`が `/health`を確認し、ロード中の503とロード済みの200を区別する。
同じHTTP確認を `consul-chat-registrar` 経由の共有 `consul-agent` からも行い、同梱時（`SINCRO_LLM_ENGINE=llama`）の bandog は `specialist` / `family` 利用時に AgentServer と LLM の両方を必須監視する。
登録と配置プロファイルに依存しない監視の詳細は[Consul設計](consul.md#bandogによる全体監視)を参照する。

`llama-model-initializer`が保存先を自動作成し、欠損モデルを取得し、既存モデルも固定ハッシュで検証する。
llama-serverはその正常終了を待つ。固定リビジョンと保存条件は
[チャット用GGUF](storage.md#チャット用gguf)を参照する。

返答本体の`SINCRO_LLAMA_MODEL_FILE`と`SINCRO_AGENT_LLM_MODEL`は次の組で指定する。後者をllamaのAPI別名にも渡す。初期化は不一致を拒否し、公開済みエージェントがあってもモデルと接続先はコード定義が環境設定から決める。指示・ツール・履歴の保存内容は維持する。配布既定はE2Bのままである。

| 本体ファイル               | API別名          |
| -------------------------- | ---------------- |
| `gemma-4-E2B-it-Q4_0.gguf` | `gemma-4-E2B-it` |
| `gemma-4-E4B-it-Q4_0.gguf` | `gemma-4-E4B-it` |
| `Qwen3-14B-Q4_K_M.gguf`    | `Qwen3-14B`      |

**設定互換性の変更**: 任意名の空でないファイルだけを受け入れる旧動作を廃止する。未登録本体は起動を拒否し、既存ファイルは変更しない。固定資産の対応表は`Docker/service-initializer/model-assets.sh`を正本とする。

## 管理者用Mastra

`agent-server` は `chat` プロファイルで同梱時だけ llama-server を待って起動する。
AgentServer・llama-server・`consul-agent`・`consul-chat-registrar`は `restart: unless-stopped`で再起動する。
登録と死活確認は[Consul設計](consul.md#複数ホストのエージェント)を参照する。
Mastra APIとStudio Editorを同じ本番コンテナに置き、内部4111をホストの `127.0.0.1:4111`だけへ公開する。
推論基盤の選択（`SINCRO_LLM_ENGINE`）はルート `.env`、LLM 接続先とモデル設定は `env/chat.env`、管理者が指定したトークン・API キーは `env/secrets.env` から渡す。トークン未指定時は
`service-initializer`が生成・保存したものをAgentServerとTextProcessorで共有する。
`compose/agent-server.yml` は家族キャラクター（`sincromisor-family`）向けの記憶統合用 LLM 設定（`SINCRO_AGENT_MEMORY_LLM_URL`・`SINCRO_AGENT_MEMORY_LLM_MODEL` は `env/chat.env`、`SINCRO_AGENT_MEMORY_LLM_API_KEY` は `env/secrets.env`、未指定時は会話用 LLM を共用）、無発話待機秒数（`SINCRO_AGENT_MEMORY_IDLE_SECONDS`、既定 `45` 秒。`SINCRO_LLAMA_SLEEP_IDLE_SECONDS` より短く保ち VRAM 解放前に統合を完了させる）、および注入トークン予算（`SINCRO_AGENT_MEMORY_PROMPT_TOKEN_BUDGET`、既定 `512`）も受け渡す。
`with-token.sh`が読込み後に既存のサービスコマンドを `exec`し、死活確認も同じ読込みを使う。
未選択のchat設定が空でも `full` / `backend` / `rtc`の構成確認は妨げない。
死活確認は認証付きAPIを使う。認証・Editor・HTTP契約は[AgentServer](../backend/services/agent-server.md)を参照する。
`text-processor` は `compose/text-processor.yml` を介して `SINCRO_CHAT_BACKEND`（既定 `specialist`）、`SINCRO_PROCESSOR_MASTRA_AGENT_ID`（既定 `sincromisor-character`）、`SINCRO_PROCESSOR_FAMILY_AGENT_ID`（既定 `sincromisor-family`）、および `worker` 向けの `SINCRO_PROCESSOR_WORKER_*` を受け取り、`env/chat.env`（認証キーは `env/secrets.env`）の設定で `specialist` / `family` / `worker` を切り替える。3 種バックエンドと家族長期記憶の全体設計は [家族長期記憶と3種のチャットバックエンド](../backend/services/family-memory-and-chat-backends.md) および [ADR-261228](../decisions/ADR-261228-chat-agent-backends-and-family-memory.md) を参照する。

## 任意の作業エージェント接続（worker / hermes-agent）

`hermes-agent` などの自律作業エージェントは、コンテキスト長要件（64,000 トークン以上）や自律実行権限の分離が必要なため、既定の `full,chat` プロファイルには同梱しない。外部ホストまたは別管理のコンテナで稼働する OpenAI 互換 API サーバー（`/v1/chat/completions`）へ `text-processor` から接続する構成とする。

1. 外部または別管理の `hermes-agent` サーバーを、`text-processor` コンテナから到達できるアドレス（例: 同一 `sincromisor-net` 上のサービス名 `http://hermes-agent:8642`、または LAN 内の別ホスト URL）で待ち受けさせる。
2. `env/chat.env`（認証キーは `env/secrets.env`）に次を設定する（設定サンプルは [examples/env/chat.env](../../../examples/env/chat.env)・[examples/env/secrets.env](../../../examples/env/secrets.env)、受け渡しは [compose/text-processor.yml](../../../compose/text-processor.yml)）。既定の `specialist` / `family` 運用では `SINCRO_PROCESSOR_WORKER_URL` / `SINCRO_PROCESSOR_WORKER_API_KEY` を未設定のまま起動できる。
    - `SINCRO_CHAT_BACKEND=worker`
    - `SINCRO_PROCESSOR_WORKER_URL=<OpenAI 互換 API のベース URL>`（必須、末尾スラッシュ有無はいずれも可）
    - `SINCRO_PROCESSOR_WORKER_MODEL=hermes-agent`（接続先サーバーのモデル名に合わせて変更）
    - `SINCRO_PROCESSOR_WORKER_API_KEY=<認証キー>`（`env/secrets.env` へ記載。認証不要のローカル構成では未設定可）
    - `SINCRO_PROCESSOR_WORKER_STREAM_TOOL_PROGRESS=false`（音声読み上げへツール進捗が混入しないよう既定 `false` を維持）
3. `agent-server` と `llama-server` を同時に使わない場合は `.env` の `COMPOSE_PROFILES` から `chat` を外して `COMPOSE_PROFILES=full`（分散構成のバックエンド側では `backend`）だけで起動できる。既存の `full,chat` 構成のまま利用することも可能。bandogは `worker` では AgentServer と LlamaServer を必須監視から外す。
4. リポジトリルートで構文確認のうえ、`text-processor` と配置対象ホストの `bandog` を再作成して設定を反映する（`restart` では `.env` / `env/*.env` の変更が反映されない）。

```sh
docker compose config --quiet
docker compose up -d --no-deps --force-recreate --wait text-processor
docker compose up -d --no-deps --force-recreate bandog
```

`worker` バックエンドの通信契約、正常/異常終端、投機的生成の無効化（`supports_speculative=False`）および診断ログの仕様は [TextProcessor](../backend/services/text-processor.md#workerバックエンドopenai互換--hermes-agentの完了と失敗) を参照する。

## コンテナの依存導入

プロジェクトの自作サービスは `pull_policy: missing` を既定とし、ローカルにイメージがなければ `ghcr.io/sincromisor` の公開イメージを取得して起動する。全件ビルドは `npm run images:build` で履歴タグを作成する。作業中の変更を起動用タグに反映する場合は[指定サービスのビルドと反映](../../guides/local-build.md#指定サービスのビルドと反映)を参照する。

`sincro-voicevox`はリポジトリ内の `Docker/voicevox/Dockerfile`から固定した公式Engineソースと段階拡大パッチを取得してビルドできる。
サービス名、内部ポート50021、`full` / `backend` / `analyzer` / `synthesizer`、`pull_policy: missing`を維持し、ホストへは公開しない。
死活確認は同梱PythonのHTTPクライアントで `/version`の成功を判定する。
起動環境変数とConsul接続先は従来どおり `.env` / `env/*.env` と Compose 既定値から供給する。
取得版と提供APIは [VoiceSynthesizer設計](../backend/services/voice-synthesizer.md#合成エンジン) を参照する。

配布イメージの更新を取り込む場合は `docker compose pull` 後に `docker compose up -d` を実行する。
GHCRへの月次更新は[コンテナイメージの公開](image-publishing.md)を参照する。

フロントエンドは `npm ci`、Pythonサービスは `uv sync --locked`で管理済みロックに従う。
Pythonサービスは公式イメージ `ghcr.io/astral-sh/uv:0.13.15`のバイナリを既存の `.local/bin`へ配置する。
依存宣言とロックが不整合ならビルドを失敗させる。Pythonはソース配置前に
`--no-install-workspace`で外部依存だけを導入し、配置後に同じグループのワークスペースを導入する。
GPU音声認識と翻訳では、文書更新時に巨大な依存層を再生成しないよう、READMEは外部依存の導入後に配置する。
起動時は `uv run --no-sync`でビルド済み環境を使う。`japanese-analyzer` の `CMD` は Uvicorn へ停止シグナルを直接届けるため `../.venv/bin/python japanese-analyzer/JapaneseAnalyzerProcess.py` で起動する。
ルートの `.dockerignore`でローカル依存・生成物・実設定・保存領域を除外する。
Pythonは全メンバーの依存宣言を保持し、ソースは対象サービスと `sincro-config` / `sincro-models`を配置する。認識サービスはモデルに依存しない `sincro-recognizer` も配置する。
音声区間抽出はビルド時にSileroとSmart Turnの固定モデルを取得・検証し、ライセンスとともに配置する。
モデルの版と準備方法は[音声区間抽出](../backend/services/speech-extractor.md#準備と検証)を参照する。
音声区間抽出のVAD開始条件は `SINCRO_EXTRACTOR_VAD_START_THRESHOLD`（既定 `0.5`）と `SINCRO_EXTRACTOR_VAD_MIN_SPEECH_MS`（既定 `96`）を `speech-extractor` へ渡す。[設定例](../../../examples/env/advanced.env) と[発話検出の設計](../backend/services/speech-extractor.md#発話検出と終端判断)を参照する。
日本語解析はマルチステージビルドで `mecari_worker` とSHA-256検証済みのMecariモデル・帰属資料を自動準備して配置し、ビルダー依存を実行イメージへ残さない。
AgentServerは独立したコンテキストの `.dockerignore`を使う。
依存を変更するときは開発環境で `npm install`または `uv lock`を実行し、
依存宣言とロックの差分を一緒に確認・コミットしてから再ビルドする。

S3には検証用構成を含めSeaweedFSを使う。MinIOは利用対象から除外し、旧Compose・Docker定義は削除済みである。

GPUサービス（`speech-recognizer`）はDeNA版Parakeet専用とし、配布イメージは `${SINCRO_REGISTRY_NAME}/speech-recognizer-parakeet:latest` を使用する（旧 `SINCRO_RECOGNIZER_MODEL` によるReazonSpeech切替は廃止済み）。推論精度は `SINCRO_RECOGNIZER_PRECISION` で指定し、配布既定は `bf16`（ネイティブBF16対応GPUが必要。非対応環境や品質比較では `fp32` を明示指定）とする。LLMや音声翻訳と単一GPU同居時のVRAMをさらに抑えたい場合は `int8`（Conformer Encoderの `torchao` weight-only INT8 量子化・約0.7 GiB割当）をオプトインで選択できる。発話中の暫定処理は `SINCRO_RECOGNIZER_PARTIAL_MODE`（既定 `throttled`、`cpu`、`gpu`）と `SINCRO_RECOGNIZER_PARTIAL_MIN_INTERVAL_MS`（既定 `600`）で制御する。待機中のVRAM解放は `SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS`（既定 `300` 秒、`0` で常駐維持）で制御し、無通信時にGPUモデル重みをホストRAMへ退避して次要求で自動復帰する（ホストRAMにモデル重み分が必要で、PyTorchのCUDAコンテキスト数百MiBは残存する）。`cpu` 選択時にオフラインで利用できるよう、`Docker/speech-recognizer-nemo/Dockerfile` にも固定ハッシュのTinyASRモデルとネイティブライブラリを `/opt/sincromisor/models/tinyasr` へ、ライセンスを `sincromisor-server/assets/3rd_party/tinyasr` へ同梱し、`SINCRO_CPU_RECOGNIZER_MODEL_DIR` から参照する（`cpu` 以外ではロードしない）。CPU単独サービスと同じ `SINCRO_CPU_RECOGNIZER_THREADS`、`SINCRO_CPU_RECOGNIZER_BEAM_SIZE`（各既定1）で調整する。また `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` をコンテナ既定として設定する。
`service-initializer`はモデルキャッシュの書込み権限とサービス間認証を準備し、
認識・テキスト処理・AgentServerが正常終了を待つ。
会話モデルの取得は `chat`専用の `llama-model-initializer`に分け、
`backend`単独起動でLLMの取得を要求しない。初期化は既存のcurlイメージとシェルで行う。
NeMoモデルは認識サービスが欠損時に取得するため、初回の死活確認には30分の準備時間を設ける。
S3用の `s3-credential-initializer`は別ボリュームへキーを生成する。
`s3-bootstrap`はその正常終了を待って選択されたキーをS3へ反映し、署名付き要求で認証を確認する。
認識と音声合成は `s3-bootstrap`の正常終了を待ち、同じキーで接続する。
変更と既存保存領域の引継ぎは[S3の認証と保存データ](storage.md#s3の認証と保存データ)を参照する。

## NeMoのGPU基盤

NeMoのビルド・実行段階は `nvidia/cuda:13.5.1-cudnn-runtime-ubuntu26.04`を使う。
現在のロックに含まれるPyTorchのCUDA 13系ライブラリに合わせた構成である。
PyTorchのTriton演算が実行時にC拡張を生成するため、実行段階にも `gcc`と `python3-dev`を導入する。
ホストにはNVIDIA Container ToolkitとGPU対応ドライバーが必要となる。
[NVIDIA互換表](https://docs.nvidia.com/deploy/cuda-compatibility/minor-version-compatibility.html)
（2026-09-06確認）ではCUDA 13系の最低ドライバー系統は580である。
PTXや新機能には追加条件があるため、最低値だけで動作を保証せず、導入先でGPU認識を確認する。

## ブラウザの公開先

`compose/frontend.yml`はHTTPをホストの `${SINCRO_FRONTEND_BIND_HOST:-127.0.0.1}:8086` からコンテナの80へ公開する（既定はループバック限定）。
標準の `configs/Caddyfile`は `:80`だけで、HTTPS・証明書は未設定である。未使用の `8443:443`は公開しない。
既定VRMの差し替え領域として `volumes/characters` を `sincro-frontend` と `sincro-rtc` の `/opt/sincromisor/custom-characters` へ読み取り専用でマウントし、`volumes/characters/default.vrm` が存在する場合のみ再ビルドなしで優先配信する（[保存領域](storage.md#既定-vrm-モデルの差し替え領域volumescharacters)）。
マイク・カメラには安全な接続条件とブラウザーの利用許可が必要となる。
同一PCのlocalhost利用と別端末向けのHTTPS・メディア到達性は[別端末・WSL2利用ガイド](../../guides/remote-access.md)、分散配置の手順は[分散配置ガイド](../../guides/distributed-deployment.md)を参照する。

## 公開ポートの選択

`full`の既定は `127.0.0.1:8086/TCP` と `127.0.0.1:3479/UDP` をホストのループバックのみへ公開する。
別端末（LAN・インターネット）やWSL2のNATモードから音声を通す場合は、`.env` で `SINCRO_PION_PUBLIC_IPV4` に加えて `SINCRO_PION_MEDIA_BIND_HOST`（到達可能なNICのIPv4または `0.0.0.0`）を明示する。別ホストのリバースプロキシからフロントHTTPへ転送する場合は `SINCRO_FRONTEND_BIND_HOST` に管理用IPv4を指定する（同一ホスト上のリバースプロキシなら既定 `127.0.0.1` のまま利用できる）。
既定の `full,chat`では管理画面の `127.0.0.1:4111/TCP`も公開する。中央ログの検索・投入は`127.0.0.1:9428/TCP`へ公開する。
Redis、S3、VOICEVOX、下流4サービス、ConsulはCompose内部で通信し、`expose`の追加も不要である。
単一ホストではConsul広告先を空欄とし、サービスの `PUBLIC_BIND_HOST`とPionの登録先はサンプルのサービス名を使う。
コンテナ内の待受アドレスは `0.0.0.0`のままとする。

追加ファイルはルートの `compose.yml`に重ねる。各サービスの既存プロファイルと依存関係を引き継ぐ。

| 追加ファイル                        | ホストへの公開 / 変更                                                      | 用途                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `compose/distributed.yml`           | 管理IPv4のTCP 8001〜8006・8008・8009・8300・8333・9428、TCP/UDP 8301・8311 | 別ホストのRTC・音声合成から下流API・S3へ接続し、Consulメンバー間で通信する |
| `compose/distributed-member.yml`    | 公開追加なし（`sincro-consul-server` と `bandog` を無効化）                | 分散子ノードで親の役割が重複起動することを防ぐ                             |
| `compose/distributed-remote-s3.yml` | 公開追加なし（認識・合成のローカル S3 起動依存を解除）                     | 別ホストの S3 を参照する子ノードで S3 が同居起動することを防ぐ             |
| `compose/management.yml`            | `127.0.0.1:8001/TCP`、`127.0.0.1:8500/TCP`                                 | ホスト上のHTTPS終端・RTC保守確認・Consul管理UI/API                         |

追加ファイルは選択されたサービスの公開先を変更し、起動範囲自体は増やさない。
`compose/distributed.yml` は `include:` 経由で `compose/distributed-ports.yml` と `${SINCRO_ENV_DIR:-env}/{distributed,advanced}.env` を読み込むため、`SINCRO_CONSUL_PUBLISH_HOST` を `env/distributed.env` へ集約したまま `-f compose.yml -f compose/distributed.yml` または `COMPOSE_FILE=compose.yml:compose/distributed.yml` で適用できる。
`SINCRO_CONSUL_PUBLISH_HOST`は管理IPv4として必須で、未設定・空欄を拒否する。
Consul広告先とサービス登録先も管理ネットワークで到達できるアドレスとし、ブラウザー用の `SINCRO_PION_PUBLIC_IPV4`と区別する。
音声合成と同居するRedis・VOICEVOX、ConsulのWAN federation、HTTPS/gRPC、ホスト向けDNSとS3メトリクスは公開しない。
ホスト別の設定と反映・確認は[分散配置のガイド](../../guides/distributed-deployment.md)を参照する。

### ノード別の配置

親ノードは `primary` プロファイルで Consul サーバーと `bandog` を起動できる。子ノードは `compose/distributed.yml` の後に `compose/distributed-member.yml` を重ねて両サービスのプロファイルを無効化用へ置換する。Compose の全プロファイル一括指定（`*`）は使わない（無効化用プロファイルまで有効になるため）。
`backend` の各機能は `extractor`、`recognizer`、`processor`、`synthesizer` で個別に選択できる。認識器は配置設定に従い、VOICEVOX 合成時は日本語解析も起動する。合成キャッシュ有効時は同居する Redis を内部ネットワークだけで使う。

認識保存・合成キャッシュが要求する S3 は既定で同居する。別ホストへ集約する利用側では `compose/distributed-remote-s3.yml` でローカルの起動依存を解除し、提供側ノードで `s3` プロファイルを選ぶ。分散時はゲートウェイの TCP 8333 を管理 IPv4 に公開し、登録先 `SINCRO_S3_PUBLIC_BIND_HOST`（既定 `sincro-s3`）も同じ IPv4 に設定する。内部の master、volume、filer は公開しない。

### 既存環境の移行

これはホストへの公開範囲を変更する破壊的変更である。JSONやWebSocketの通信形式、コンテナ内ポートは変更しない。
単一ホスト既定の `8086/TCP` と `3479/UDP` のバインド先は `0.0.0.0` から `127.0.0.1` へ変更された。別端末から直接アクセスしていた環境や別ホストのリバースプロキシを使っている環境、WSL2 の既定 NAT モードでは、`.env` に `SINCRO_PION_MEDIA_BIND_HOST`（必要に応じ `SINCRO_FRONTEND_BIND_HOST`）を明示設定して再作成する。
分散配置では再作成前に、下流側とRTC側の両方で追加ファイルの選択と管理IPを設定する。
単一ホストへ移行する場合は、Consul広告先を空欄、サービス登録先を内部サービス名へ戻してから公開を削除する。
サンプルのメディアUDPは3478から3479へ変更したが、既存 `.env`の指定値を自動変更しない。

反映と到達確認は[別端末・WSL2利用ガイド](../../guides/remote-access.md)および[分散配置ガイド](../../guides/distributed-deployment.md)に従う。管理APIは追加ファイル使用時もループバック限定とし、SeaweedFS内部サービスのネットワーク分離と保存ボリュームを維持する。

## 共有橋渡しネットワーク

ルート `compose.yml`の `sincromisor-net`は
`${SINCRO_COMPOSE_NETWORK_SUBNET:-172.28.0.0/16}`をIPAMサブネットとして使う（設定変更時はルート `.env` に指定する）。

通常のPionサービスは `sincro-rtc`とし、コンテナIPv4はDockerが動的に割り当てる。
`--media-udp-port ${SINCRO_PION_MEDIA_UDP_PORT}`と `--interface ${SINCRO_PION_INTERFACE}`はコンテナ内の
共有UDP多重化処理の待受先を選び、`--service-bind-host ${SINCRO_PION_SERVICE_BIND_HOST}`はConsul登録アドレスを決める。
ローカルDocker Composeの既定サービスの待受ホストは`sincro-rtc`である。別ホストConsulを使う場合はConsulから死活確認可能な
PionホストのVPNアドレスを指定する。ブラウザへ広告するIPv4は別値とする。`SINCRO_PION_PUBLIC_IPV4`の既定値は同じホスト向けの `127.0.0.1`とし、閉じたLANの別端末から使う場合はLANアドレスを指定する。インターネット上の公開IPを必須にしない。

標準構成のPionは `${SINCRO_PION_MEDIA_BIND_HOST:-127.0.0.1}:${SINCRO_PION_MEDIA_UDP_PORT}`（サンプルは3479）をホスト・コンテナ同値のUDPポートとして公開する（既定はループバック限定）。
TCP 8001は内部待受のみとし、ブラウザのHTTP通信はフロントのCaddyから転送する。
`SINCRO_PION_PUBLIC_IPV4`、`SINCRO_PION_STUN`、`SINCRO_RTC_MAX_SESSIONS`、
`SINCRO_PION_FFMPEG_PATH`、`SINCRO_EXTRACTOR_CHAT_MAX_SILENCE_MS`（既定 `800`）、
`SINCRO_EXTRACTOR_SINCRO_MAX_SILENCE_MS`（既定 `600`）、
`SINCRO_BARGE_IN_ENABLED`（既定 `false`）、
`SINCRO_BARGE_IN_MIN_SPEECH_MS`（既定 `200`）、
`SINCRO_PREEMPTIVE_LLM_ENABLED`（既定 `false`）、
`SINCRO_PREEMPTIVE_LLM_MAX_CONCURRENT`（既定 `1`）、
`SINCRO_PREEMPTIVE_LLM_PAUSE_MS`（既定 `250`）はPionコマンドへ直接渡す。
`SINCRO_RECOGNIZER_LAYOUT` は同じコマンドの `--recognizer-layout` で会話モードの提供可否を指定する。既定値と試作配置の適用範囲は[配置とモード選択](../../migration/multimodal-asr/README.md#配置とモード選択)を参照する。
Passkey 認証設定（`SINCRO_AUTH_MODE`・`SINCRO_AUTH_RP_ID`・`SINCRO_AUTH_RP_NAME`・`SINCRO_AUTH_ORIGINS`・`SINCRO_AUTH_DB_PATH`・`SINCRO_AUTH_AGENT_SERVER_URL`・`SINCRO_AGENT_ADMIN_TOKEN`）は `compose/sincro-rtc.yml` の `environment` で受け渡し、名前付きボリューム `sincro-auth-data` を `/var/lib/sincromisor/auth` へ、`service-auth` を `/run/sincromisor-auth` へ読み取り専用マウントする（既定は `SINCRO_AUTH_MODE=disabled`）。`service-initializer` への起動依存は追加せず、`rtc` 単体プロファイルでも起動を妨げない。これにより `docker compose exec sincro-rtc sincro-rtc auth create-bootstrap` 等のホスト CLI も同じ `SINCRO_AUTH_DB_PATH` とボリュームを参照できる。なお分散配置では `agent-server:4111` のループバック限定原則を維持するため、RTC 専用ホストから `/admin/` の家族記憶管理プロキシを併用する場合は管理経路の到達先と共通の `SINCRO_AGENT_ADMIN_TOKEN` を明示設定する（導入・運用手順は [Passkey認証の導入とメンバー招待](../../guides/passkey-setup.md) および [復旧と運用](../../guides/passkey-recovery.md) を参照）。

通常運用は `.env`の `COMPOSE_PROFILES`に `full`または `rtc`を設定してPionを起動する。Pionは同じComposeの
`consul-agent`のHTTP 8500を使い、`SINCRO_PION_SERVICE_BIND_HOST`をConsulサービスアドレスとして登録する。
`rtc`は新しいConsulサーバーを起動せず、`SINCRO_CONSUL_SERVER_HOST:8301`へ参加する。`full`は既存のローカルサーバーを維持する。
エージェントのHTTP 8500はホストへ公開せず、Pionは`depends_on`で`consul-agent`の死活確認成功後に起動し、
`/health/ready`を10秒間隔・5秒時間切れで監視する。管理ネットワークでの広告先とポートは[Consul設計](consul.md#複数ホストのエージェント)に従う。

`SINCRO_PION_STUN`のサンプルは空欄とし、同じホストから直接UDP通信する。外部STUNを使う管理構成では接続先を指定する。STUNを空にしても広告IPv4とメディアUDPポートへの到達性は必要であり、STUNだけでNATやファイアウォールの制約は解決しない。現行はIPv4・UDPでの直接接続が前提でTURNは未対応。詳細は[別端末・WSL2利用ガイド](../../guides/remote-access.md)を参照する。

既存Dockerネットワークとサブネットが重複する環境では、`SINCRO_COMPOSE_NETWORK_SUBNET`だけを未使用サブネットへ変更する。

## 対象範囲

- 対象
    - `compose.yml`
    - `compose/*.yml`
    - `examples/compose.env`、`examples/env/*.env`
    - サービスプロファイル / 環境変数受け渡し
- 非対象
    - 個別サービス内部実装
    - 本番処理の組み立ての詳細

## 責務

- サービスコンテナのビルド / イメージ / コマンド / 死活確認を定義する。
- 環境変数をサービスへ注入する。
- Consul、Redis、SeaweedFSなどの周辺サービスを接続する。
- プロファイルごとの起動単位を定義する。

## 変更時の確認

- 新しい環境変数を追加したら `examples/compose.env` または該当する `examples/env/*.env`、Docker Composeの環境変数設定（既定値含む）、設定クラス、`sincromisor-config/internal/schema/fields.go` を同時更新する。コンテナ内待受・固定パスなど配布 Compose で変更しない内部項目は `compose/*.yml` の既定値に留め、テンプレートへは載せない。
- PionサービスはコンテナIPv4を固定せず、Dockerの動的割当とインターフェース選択を使う。
- サービス名やポートを変える場合はConsul、代替処理設定、契約を確認する。
- 下流サービスを追加/削除する場合はWebSocket契約を確認する。
- フロントエンド / バックエンドの片側だけで完結する変更にしない。

## ログ基盤

各サービスのプロファイルにVector・転送Caddy・ログ収集登録コンテナを同梱し、ホスト単位の共有 `consul-agent` へ登録する。Vector以外の全サービスはDockerの `fluentd` ログドライバーを使い、`fluentd-async=true`・`fluentd-buffer-limit=4096`（件数上限）・`mode=non-blocking`（4MiB）でホストのループバック `127.0.0.1:${SINCRO_LOG_COLLECTOR_PORT:-24224}` にあるVectorへ転送する。これにより中央や収集サービスが停止していても会話サービスや初期化コンテナの起動・処理を止めない。Vector自身は循環と起動時相互依存を避けるため `local` ドライバーでローカル保持し、実行中の診断だけを `internal_logs` で収集する。`Docker/logging/vector` の配布イメージを通常起動でビルドし、ホストのjournalやDockerソケットには依存しない。受信設定・収集範囲の限界・死活監視は[Fluentd受信と収集確認](logging.md#fluentd受信と収集確認)と[ログの保存と検索](logging.md)を参照する。

## 参照

- `documents/design/infrastructure/consul.md`
- `documents/design/infrastructure/storage.md`
- `documents/design/archive/legacy-flat/service_compose.md`
