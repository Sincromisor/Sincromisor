# インフラ: Docker Compose

## 要約

- Docker Composeは各ホストのサービス配置を定義する。複数ホスト運用ではホストごとのプロファイルとConsulエージェントを維持する。
- `.env`、Docker Composeサービス、Pion / フロントエンド設定の3点を常に整合させる。
- `full` / `rtc`プロファイルはPion版 `sincro-rtc`を起動する。

利用者向けの接続・配置は[別端末からの利用と分散配置](../../guides/network-deployment.md)を参照する。

## ローカル起動の原則

利用者がプロジェクトやLLMの知識を持つことを前提にしない。
配布用の設定を置いた後は `docker compose up`だけで起動し、同じホストの
`http://localhost:8086/`から会話できる構成にする。
READMEは起動と利用できる機能を案内し、内部のモデル形式や追加ファイルの選別を利用者に要求しない。

- 手順の入口は[README](../../../README.md#ローカル環境でサーバーを動かす)。`examples/compose.env`をルートの `.env`へコピーする。同じホストでは設定編集を要しない。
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

## 任意の日本語解析

[日本語解析サービス](../backend/services/japanese-analyzer.md)は `analyzer` でのみ起動する。
既定の `full,chat` や `backend` には含めない。併用する場合は `.env` の `COMPOSE_PROFILES` に `,analyzer` を追記する。
単独の検証では以下のようにConsulサーバー、合成用エージェント、VOICEVOXと解析サービスだけを選べる。
ホストに解析ポートは公開しない。プロファイルの追加だけではVoiceSynthesizerの取得先は変わらない。

標準解析は `SINCRO_ANALYZER_MODE=voicevox`（既定）でモデル不要。
先に空の保存先を用意すると、後から同じユーザーでモデルを配置できる。

```sh
mkdir -p volumes/mecari volumes/proper-noun-dictionaries
docker compose --profile analyzer config --quiet
docker compose --profile analyzer config --services
docker compose --profile analyzer up -d --wait
docker compose --profile analyzer exec japanese-analyzer curl -fsS http://127.0.0.1:8008/api/v1/JapaneseAnalyzer/statuses
docker compose --profile analyzer exec japanese-analyzer curl -fsi -H 'Content-Type: application/json' -d '{"text":"東京へ行きますか？","style_id":0}' http://127.0.0.1:8008/api/v1/JapaneseAnalyzer/voicevox/audio_query
```

Mecariへ切り替える場合はLinux amd64で[固定版の取得とビルド](../backend/services/japanese-analyzer-mecari.md)を行う。
[保存先と権限](storage.md#日本語解析のモデルと辞書)を確認し、`.env` に `SINCRO_ANALYZER_MODE=mecari` を指定する。
辞書は任意で、`SINCRO_ANALYZER_PROPER_NOUN_DICTIONARY` にコンテナ内のCSVパスを指定する。数値・記号の調整は `SINCRO_ANALYZER_NORMALIZATION_RULES=false` で無効にできる。

```sh
uv run --no-config --group japanese-analyzer python -m japanese_analyzer.mecari.assets volumes/mecari
bash sincromisor-server/japanese-analyzer/native/mecari_worker/build_worker.sh volumes/mecari
docker compose --profile analyzer up -d --no-deps --build --force-recreate --wait japanese-analyzer
```

上の再作成コマンドは依存先が稼働済みの場合に使う。モデルやワーカーの更新前には解析サービスを停止し、版とハッシュを確認した資材を配置する。
設定・辞書の変更後も再作成し、上記の疎通例で版と代替ヘッダーを確認する。
モデル未準備時の503は失敗扱いで、起動猶予は読込み上限30秒を含む40秒。
ワーカー停止後に正常な候補から外れたままなら、資材を確認して `docker compose --profile analyzer restart japanese-analyzer` で復旧する。
会話に使う場合は `backend` または `full` と併用し、解析の疎通後に `.env` で [クエリ取得先](../backend/services/voice-synthesizer.md#クエリ取得先の選択)を `SINCRO_SYNTHESIZER_QUERY_SOURCE=japanese_analyzer` にする。
会話の終了を待ち、`docker compose up -d --no-deps --build --wait voice-synthesizer` で反映する。解析は任意なので起動依存に含めない。
解析だけを外すときは取得先を `direct` に戻し同様に反映する。続いて `docker compose --profile analyzer stop japanese-analyzer` で[登録解除](consul.md#日本語解析の登録と探索)を確認し、プロファイルから `analyzer` を外す。

## 任意の音声翻訳

[音声翻訳サービス](../backend/services/speech-translator.md)は独立した `translate` プロファイルで起動する。既定の `full,chat` と `backend` には含めない。会話と併用する場合は `.env` の `COMPOSE_PROFILES` に `,translate` を追記する。
単独で選ぶ場合の起動対象は翻訳サービス、専用Consulエージェント、Consulサーバーである。bandogの必須監視対象にも含めない。

実推論では [モデルを事前配置](storage.md#音声翻訳モデル)し、Linux、CUDA 13対応のNVIDIAドライバーとContainer Toolkit、bfloat16対応GPUを用意する。GPUメモリーの目安は保存領域の説明を参照し、既存の認識器・LLMとの同時稼働分を確保する。
コンテナは `speech-translator-cuda` 依存グループでビルドし、既定の `SINCRO_TRANSLATOR_ENGINE=livoice`、`SINCRO_TRANSLATOR_QUANTIZATION=bf16`、およびアイドル時CPU退避 `SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS=300`（`0` で常駐維持。無通信時にモデル本体と声码器をホストRAMへ退避してVRAMを解放し、次セッション開始時に数秒で自動復帰する。ホストRAMにモデル分が必要で、PyTorchのCUDAコンテキスト数百MiBは残存する）で起動する。16 GB級GPUでブラウザー描画と併用する場合は `thinker-int4`（品質優先で省VRAM化する場合は `thinker-int8`）、12 GB級GPUで単独運用する場合は `int4` を `.env` の `SINCRO_TRANSLATOR_QUANTIZATION` に指定してコンテナを再作成する。モデルは読み取り専用でマウントする。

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

分散配置では `compose/distributed.yml` を重ね、翻訳サービスの登録先をホストの管理IPv4（`SINCRO_TRANSLATOR_PUBLIC_BIND_HOST`）と公開ポート8009に設定する。専用Consulエージェントは [8324のLAN gossip](consul.md#複数ホストの接続設定)を利用する。

## 認識器の配置

`SINCRO_RECOGNIZER_LAYOUT`を起動対象、Goの新規・再接続先、提供する会話モード、bandogの監視対象に共通で使う。未指定時は`current`とする。

| 配置         | 起動する認識器   | chat  | sincro     |
| ------------ | ---------------- | ----- | ---------- |
| `current`    | NeMo             | NeMo  | NeMo       |
| `cpu-chat`   | CPU              | CPU   | 提供しない |
| `hybrid`     | NeMoとCPU        | CPU   | NeMo       |
| `gemma-chat` | CPU補助付きGemma | Gemma | 提供しない |

GPU負荷を抑える構成の選び方として、GPU認識器を使う `current` / `hybrid` では `SINCRO_RECOGNIZER_PARTIAL_MODE`（既定 `throttled`、CPU余力があれば `cpu`、最大追従は `gpu`）で発話中のGPU負荷を調整する。`chat` だけCPU認識器へ分離して `sincro` のみGPU認識器を使う場合は `hybrid`、`chat` のみでGPU認識器を起動しない場合は `cpu-chat` を選ぶ。

ルートの`include.path`が各サービス定義と`compose/recognizer-layouts/<配置>.yml`を順に結合する。
配置ファイルは`!override`で認識器と専用Consulエージェントのプロファイルを置換する。
非選択のサービスは内部用`recognizer-disabled`だけに属し、`full`や`backend`から起動・ビルドされない。
各定義を保持するため、`compose/distributed.yml`の公開ポート設定を重ねてもサービス定義が欠けない。
未知の配置は対応するファイルがなく構成解決に失敗する。
この結合には`!override`対応のDocker Compose 2.24.4以降を使う（[公式の結合仕様](https://docs.docker.com/reference/compose-file/merge/)）。

ホストの役割を指定する既存の`COMPOSE_PROFILES`は維持する。配置専用の追加プロファイル指定は不要で、
抽出・合成・保存・初期化・ログ収集の選択は変わらない。チャットには引き続き`chat`も指定する。
配置を変更するときは旧配置で不要になる認識器と専用エージェントを停止してから新配置を起動する。
プロファイル変更だけでは既に動いている旧サービスは停止しない。モデル保存領域の削除は不要である。

CPUは`SpeechRecognizerCPU`として専用エージェントへ登録する。内部待受は8003、分散時のホスト公開は8006で、
NeMoの8003と競合しない。`SINCRO_CPU_RECOGNIZER_HOST/PORT`をサービス内の共通待受設定へ渡し、
`SINCRO_CPU_RECOGNIZER_PUBLIC_BIND_HOST/PORT`にはGoとConsulから到達できる登録先を指定する。
分散時は管理IPv4と8006を使う。固定モデルはイメージに含め、空のモデル用ボリュームを重ねない。
辞書、録音保存、S3認証は共通設定を使う。CPUにはGPUの予約を付けない。

Gemmaは`SpeechRecognizerGemma`として登録し、内部待受8003・分散公開8007を使う。`SINCRO_GEMMA_RECOGNIZER_HOST/PORT`と`PUBLIC_BIND_HOST/PORT`を分け、分散時は後者へ管理IPv4と8007を指定する。専用Consulのgossipは8323を使う。CPU補助は同サービス内に含み、独立CPU・NeMoは起動しない。

`gemma-chat`は転写専用`llama-transcriber`と`transcriber-model-initializer`も`full/backend`へ含める。実行イメージは `llama-server` と共通の `${SINCRO_LLAMA_IMAGE:-ghcr.io/ggml-org/llama.cpp:server-cuda13}` を使う。固定E4B本体・専用投影器・4096文脈・1枠を返答用LLMと分け、`/health`が通ってから認識器を起動する。保存領域は`SINCRO_GEMMA_RECOGNIZER_MODEL_DIR`で指定する。転写用URLと本体は返答用モデルの設定変更に追随しない。省VRAM推論設定（`SINCRO_LLAMA_FLASH_ATTN` / `CACHE_TYPE_K` / `CACHE_TYPE_V` / `BATCH_SIZE` / `UBATCH_SIZE` / `SLEEP_IDLE_SECONDS`）は `llama-server` と共通の既定値を引き継ぎ、GPU層数とKVオフロードは `SINCRO_LLAMA_TRANSCRIBER_GPU_LAYERS` / `SINCRO_LLAMA_TRANSCRIBER_NO_KV_OFFLOAD`（空欄時は共通 `SINCRO_LLAMA_*` に追随）で個別に調整できる。旧配置の停止では、不要になった転写サーバーも停止対象に含める。

## チャット用LLM

`compose/llama-server.yml`は `chat`専用で、`full` / `backend` / `rtc`単独の起動範囲を増やさない。
`full,chat`を選ぶと既存サービスにLLMとAgentServerを加え、TextProcessorのchat入口がMastraへ接続する。
内部待受は `0.0.0.0:8080`、OpenAI互換URLは `http://llama-server:8080/v1`、
既定のモデル識別子は `gemma-4-E2B-it`。ホストへポートを公開しない。

公式CUDA 13チャネルイメージ（`ghcr.io/ggml-org/llama.cpp:server-cuda13`）と推論設定の正本は `compose/llama-server.yml` と `compose/speech-recognizer-gemma.yml` である。`examples/compose.env` の `SINCRO_LLAMA_IMAGE` は空欄の任意上書き項目とし、既存 `.env` に旧ダイジェスト値が残っている場合は空欄へ戻して既定チャネルへ追随させる。更新時は `docker compose pull` の前に現用イメージIDを控え、更新後の `/health` と最小推論を確認する。
NVIDIA GPUを1台予約し、`SINCRO_LLAMA_GPU_LAYERS`（既定 `99` で全層GPU配置、`0` でCPU実行・音声投影器も `--no-mmproj-offload` でCPU配置、中間値で部分オフロード）で層配置を制御する（ComposeのGPU予約自体は維持する）。既定ではFlash Attention（`SINCRO_LLAMA_FLASH_ATTN=on`）、KVキャッシュ量子化（`SINCRO_LLAMA_CACHE_TYPE_K=q8_0` / `SINCRO_LLAMA_CACHE_TYPE_V=q8_0`）、音声対話向けのバッチ設定（`SINCRO_LLAMA_BATCH_SIZE=512` / `SINCRO_LLAMA_UBATCH_SIZE=256`）、アイドル時のVRAM解放（`SINCRO_LLAMA_SLEEP_IDLE_SECONDS=300`、0で常駐維持・上限86400秒）を有効にし、極小VRAM環境向けには `SINCRO_LLAMA_NO_KV_OFFLOAD=true`（既定 `false`）でKVキャッシュをCPUへ逃がせる。アイドルスリープ中はモデル重みとKVキャッシュのVRAMを解放しつつ `/health` はHTTP 200を返し続け（ヘルスチェックの定期実行では起床しない）、次の推論要求で自動復帰する（復帰時はモデル再読込みのためE2Bで約1〜2秒程度の初回遅延が生じる）。Flash Attentionを `off` にする場合は `SINCRO_LLAMA_CACHE_TYPE_V` を `f16` 等の非量子化型へ合わせる必要がある。不正値および非互換な組み合わせは `Docker/logging/start-llama.sh` が起動前に明示エラーで拒否する。CPU側は6スレッド、4096トークン・1スロットとする。音声認識とGPUメモリーを共有するため、同時稼働時の容量を確保する。ツール呼出しにはGGUF内のJinjaテンプレートを使い、
`--reasoning off`で思考生成を無効にする。`SINCRO_LLAMA_*`はルート `.env`からコマンドとマウントへ渡す。
イメージ内の `curl --fail`が `/health`を確認し、ロード中の503とロード済みの200を区別する。
同じHTTP確認を `consul-agent-chat`からも行い、bandogはAgentServerとLLMの両方を必須監視する。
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

`agent-server`は `chat`プロファイルでllama-serverを待って起動する。
AgentServer・llama-server・`consul-agent-chat`は `restart: unless-stopped`で再起動する。
専用エージェントの登録と死活確認は[Consul設計](consul.md#複数ホストのエージェント)を参照する。
Mastra APIとStudio Editorを同じ本番コンテナに置き、内部4111をホストの `127.0.0.1:4111`だけへ公開する。
LLM設定と管理者が指定したトークンは `.env`から渡す。トークン未指定時は
`service-initializer`が生成・保存したものをAgentServerとTextProcessorで共有する。
`with-token.sh`が読込み後に既存のサービスコマンドを `exec`し、死活確認も同じ読込みを使う。
未選択のchat設定が空でも `full` / `backend` / `rtc`の構成確認は妨げない。
死活確認は認証付きAPIを使う。認証・Editor・HTTP契約は[AgentServer](../backend/services/agent-server.md)を参照する。

## コンテナの依存導入

プロジェクトのサービスは `pull_policy: build`で現在のソースから自動ビルドする。
既存のビルドキャッシュを再利用し、起動前の手動ビルドを求めない。

`sincro-voicevox`はリポジトリ内の `Docker/voicevox/Dockerfile`から固定した公式Engineソースと段階拡大パッチを取得してビルドする。
サービス名、内部ポート50021、`full` / `backend`、`pull_policy: build`を維持し、ホストへは公開しない。
死活確認は同梱PythonのHTTPクライアントで `/version`の成功を判定する。
起動環境変数とConsul接続先は従来どおり `.env`から供給する。
取得版と提供APIは [VoiceSynthesizer設計](../backend/services/voice-synthesizer.md#合成エンジン) を参照する。

配布イメージを使う管理構成では `docker compose up -d --no-build --pull missing`を指定する。
GHCRへの月次更新は[コンテナイメージの公開](image-publishing.md)を参照する。

フロントエンドは `npm ci`、Pythonサービスは `uv sync --locked`で管理済みロックに従う。
Pythonサービスは公式イメージ `ghcr.io/astral-sh/uv:0.13.5`のバイナリを既存の `.local/bin`へ配置する。
依存宣言とロックが不整合ならビルドを失敗させる。Pythonはソース配置前に
`--no-install-workspace`で外部依存だけを導入し、配置後に同じグループのワークスペースを導入する。
起動時は `uv run --no-sync`でビルド済み環境を使う。
ルートの `.dockerignore`でローカル依存・生成物・実設定・保存領域を除外する。
Pythonは全メンバーの依存宣言を保持し、ソースは対象サービスと `sincro-config` / `sincro-models`を配置する。認識サービスはモデルに依存しない `sincro-recognizer` も配置する。
音声区間抽出はビルド時にSileroとSmart Turnの固定モデルを取得・検証し、ライセンスとともに配置する。
モデルの版と準備方法は[音声区間抽出](../backend/services/speech-extractor.md#準備と検証)を参照する。
AgentServerは独立したコンテキストの `.dockerignore`を使う。
依存を変更するときは開発環境で `npm install`または `uv lock`を実行し、
依存宣言とロックの差分を一緒に確認・コミットしてから再ビルドする。

S3には検証用構成を含めSeaweedFSを使う。MinIOは利用対象から除外し、旧Compose・Docker定義は削除済みである。

GPUサービスの `SINCRO_RECOGNIZER_MODEL` は `parakeet`（配布既定）または `nemo`。同じ値をビルド時と起動時に渡す。推論精度は `SINCRO_RECOGNIZER_PRECISION` で指定し、配布既定は `bf16`（ネイティブBF16対応GPUが必要。非対応環境や品質比較では `fp32` を明示指定）とする。`parakeet` でLLMや音声翻訳と単一GPU同居時のVRAMをさらに抑えたい場合は `int8`（Conformer Encoderの `torchao` weight-only INT8 量子化、`parakeet` 専用・約0.7 GiB割当）をオプトインで選択できる。発話中の暫定処理は `SINCRO_RECOGNIZER_PARTIAL_MODE`（既定 `throttled`、`cpu`、`gpu`）と `SINCRO_RECOGNIZER_PARTIAL_MIN_INTERVAL_MS`（既定 `600`）で制御する。待機中のVRAM解放は `SINCRO_RECOGNIZER_IDLE_OFFLOAD_SECONDS`（既定 `300` 秒、`0` で常駐維持）で制御し、無通信時にGPUモデル重みをホストRAMへ退避して次要求で自動復帰する（ホストRAMにモデル重み分が必要で、PyTorchのCUDAコンテキスト数百MiBは残存する）。`cpu` 選択時にオフラインで利用できるよう、`Docker/speech-recognizer-nemo/Dockerfile` にも固定ハッシュのKodamaモデルを `/opt/sincromisor/models/kodama` へ、ライセンスを `sincromisor-server/assets/3rd_party/kodama` へ同梱し、`SINCRO_CPU_RECOGNIZER_MODEL_DIR` から参照する（`cpu` 以外ではロードしない）。また `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` をコンテナ既定として設定する。
以前の `nue`指定は非互換となり、ビルドでは依存導入前に拒否する。切替と復帰は[利用手順](../../../README.md#gpu音声認識モデルを切り替える)を参照する。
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

NeMoのビルド・実行段階は `nvidia/cuda:13.0.3-cudnn-runtime-ubuntu24.04`を使う。
現在のロックに含まれるPyTorchのCUDA 13系ライブラリに合わせた構成である。
PyTorchのTriton演算が実行時にC拡張を生成するため、実行段階にも `gcc`と `python3-dev`を導入する。
ホストにはNVIDIA Container ToolkitとGPU対応ドライバーが必要となる。
[NVIDIA互換表](https://docs.nvidia.com/deploy/cuda-compatibility/minor-version-compatibility.html)
（2026-09-06確認）ではCUDA 13系の最低ドライバー系統は580である。
PTXや新機能には追加条件があるため、最低値だけで動作を保証せず、導入先でGPU認識を確認する。

## ブラウザの公開先

`compose/frontend.yml`はHTTPをホストの8086からコンテナの80へ公開する。
標準の `configs/Caddyfile`は `:80`だけで、HTTPS・証明書は未設定である。未使用の `8443:443`は公開しない。
マイク・カメラには安全な接続条件とブラウザーの利用許可が必要となる。
同一PCのlocalhost利用、別端末向けのHTTPS・メディア到達性、分散配置の手順は[ネットワーク利用ガイド](../../guides/network-deployment.md)を参照する。

## 公開ポートの選択

`full`は `8086/TCP`とメディアUDPをホストへ公開する。
既定の `full,chat`では管理画面の `127.0.0.1:4111/TCP`も公開する。中央ログの検索・投入は`127.0.0.1:9428/TCP`へ公開する。
Redis、S3、VOICEVOX、下流4サービス、ConsulはCompose内部で通信し、`expose`の追加も不要である。
単一ホストではConsul広告先を空欄とし、サービスの `PUBLIC_BIND_HOST`とPionの登録先はサンプルのサービス名を使う。
コンテナ内の待受アドレスは `0.0.0.0`のままとする。

追加ファイルはルートの `compose.yml`に重ねる。各サービスの既存プロファイルと依存関係を引き継ぐ。

| 追加ファイル              | ホストへの公開                                                       | 用途                                                         |
| ------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------ |
| `compose/distributed.yml` | 管理IPv4のTCP 8001〜8007・8009・8300・9428、TCP/UDP 8301・8311〜8324 | 別ホストのRTCから下流APIへ接続し、Consulメンバー間で通信する |
| `compose/management.yml`  | `127.0.0.1:8001/TCP`、`127.0.0.1:8500/TCP`                           | ホスト上のHTTPS終端・RTC保守確認・Consul管理UI/API           |

追加ファイルは選択されたサービスの公開先を変更し、起動範囲自体は増やさない。
`SINCRO_CONSUL_PUBLISH_HOST`は管理IPv4として必須で、未設定・空欄を拒否する。
Consul広告先とサービス登録先も管理ネットワークで到達できるアドレスとし、ブラウザー用の `SINCRO_PION_PUBLIC_IPV4`と区別する。
音声合成と同居するRedis・S3・VOICEVOX、ConsulのWAN federation、HTTPS/gRPC、ホスト向けDNSとS3メトリクスは公開しない。
ホスト別の設定と反映・確認は[分散配置のガイド](../../guides/network-deployment.md#処理を複数ホストへ分散する)を参照する。

### 既存環境の移行

これはホストへの公開範囲を変更する破壊的変更である。JSONやWebSocketの通信形式、コンテナ内ポートは変更しない。
分散配置では再作成前に、下流側とRTC側の両方で追加ファイルの選択と管理IPを設定する。
単一ホストへ移行する場合は、Consul広告先を空欄、サービス登録先を内部サービス名へ戻してから公開を削除する。
サンプルのメディアUDPは3478から3479へ変更したが、既存 `.env`の指定値を自動変更しない。

反映と到達確認は[ネットワーク利用ガイド](../../guides/network-deployment.md)に従う。管理APIは追加ファイル使用時もループバック限定とし、SeaweedFS内部サービスのネットワーク分離と保存ボリュームを維持する。

## 共有橋渡しネットワーク

ルート `compose.yml`の `sincromisor-net`は
`${SINCRO_COMPOSE_NETWORK_SUBNET}`をIPAMサブネットとして使う。既定値は
`examples/compose.env`の `172.28.0.0/16`である。

通常のPionサービスは `sincro-rtc`とし、コンテナIPv4はDockerが動的に割り当てる。
`--media-udp-port ${SINCRO_PION_MEDIA_UDP_PORT}`と `--interface ${SINCRO_PION_INTERFACE}`はコンテナ内の
共有UDP多重化処理の待受先を選び、`--service-bind-host ${SINCRO_PION_SERVICE_BIND_HOST}`はConsul登録アドレスを決める。
ローカルDocker Composeの既定サービスの待受ホストは`sincro-rtc`である。別ホストConsulを使う場合はConsulから死活確認可能な
PionホストのVPNアドレスを指定する。ブラウザへ広告するIPv4は別値とする。`SINCRO_PION_PUBLIC_IPV4`の既定値は同じホスト向けの `127.0.0.1`とし、閉じたLANの別端末から使う場合はLANアドレスを指定する。インターネット上の公開IPを必須にしない。

標準構成のPionは `${SINCRO_PION_MEDIA_UDP_PORT}`（サンプルは3479）をホスト・コンテナ同値のUDPポートとして公開する。
TCP 8001は内部待受のみとし、ブラウザのHTTP通信はフロントのCaddyから転送する。
`SINCRO_PION_PUBLIC_IPV4`、`SINCRO_PION_STUN`、`SINCRO_RTC_MAX_SESSIONS`、
`SINCRO_PION_FFMPEG_PATH`はPionコマンドへ直接渡す。
`SINCRO_RECOGNIZER_LAYOUT` は同じコマンドの `--recognizer-layout` で会話モードの提供可否を指定する。既定値と試作配置の適用範囲は[配置とモード選択](../../migration/multimodal-asr/README.md#配置とモード選択)を参照する。

通常運用は `.env`の `COMPOSE_PROFILES`に `full`または `rtc`を設定してPionを起動する。Pionは同じComposeの
`consul-agent-rtc`のHTTP 8500を使い、`SINCRO_PION_SERVICE_BIND_HOST`をConsulサービスアドレスとして登録する。
`rtc`は新しいConsulサーバーを起動せず、`SINCRO_CONSUL_SERVER_HOST:8301`へ参加する。`full`は既存のローカルサーバーを維持する。
エージェントのHTTP 8500はホストへ公開せず、Pionは`depends_on`で`consul-agent-rtc`の死活確認成功後に起動し、
`/health/ready`を10秒間隔・5秒時間切れで監視する。管理ネットワークでの広告先とポートは[Consul設計](consul.md#複数ホストのエージェント)に従う。

`SINCRO_PION_STUN`のサンプルは空欄とし、同じホストから直接UDP通信する。外部STUNを使う管理構成では接続先を指定する。STUNを空にしても広告IPv4とメディアUDPポートへの到達性は必要であり、STUNだけでNATやファイアウォールの制約は解決しない。現行はIPv4・UDPでの直接接続が前提でTURNは未対応。詳細は[ネットワーク配備ガイド](../../guides/network-deployment.md)を参照する。

既存Dockerネットワークとサブネットが重複する環境では、`SINCRO_COMPOSE_NETWORK_SUBNET`だけを未使用サブネットへ変更する。

## 対象範囲

- 対象
    - `compose.yml`
    - `compose/*.yml`
    - `examples/compose.env`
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

- 新しい環境変数を追加したら `examples/compose.env`、Docker Composeの環境変数設定、設定クラスを同時更新する。
- PionサービスはコンテナIPv4を固定せず、Dockerの動的割当とインターフェース選択を使う。
- サービス名やポートを変える場合はConsul、代替処理設定、契約を確認する。
- 下流サービスを追加/削除する場合はWebSocket契約を確認する。
- フロントエンド / バックエンドの片側だけで完結する変更にしない。

## ログ基盤

各サービスのプロファイルにVector・転送Caddy・収集用Consulを同梱する。全サービスはjournaldドライバーと4MiBのnon-blockingバッファを使い、中央停止で本体を待たせない。旧local原本からの移行にはコンテナ再作成が必要である。Vectorはホストjournalを読取専用で受け取り、`Docker/logging/vector`の配布イメージを通常起動でビルドする。journalの保存前提・権限・収集異常の監視は[ホストjournal](logging.md#ホストのjournal)を参照する。中央の保存・公開先・Consul登録は[ログの保存と検索](logging.md)を参照する。

## 参照

- `documents/design/infrastructure/consul.md`
- `documents/design/infrastructure/storage.md`
- `documents/design/archive/legacy-flat/service_compose.md`
