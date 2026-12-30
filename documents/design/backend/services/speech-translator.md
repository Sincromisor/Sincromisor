# バックエンドサービス: SpeechTranslator

## 要約

- `speech-translator` は `translate` モード専用のリアルタイム音声翻訳 Python サービスである。
- 既存の 4 段パイプライン（抽出・認識・応答生成・音声合成）を通さず、`sincro-rtc` から WebSocket `/api/v1/SpeechTranslator/translate` へ直結する。
- 本番推論エンジン `livoice`（Linux + NVIDIA CUDA）と開発・CI 用の軽量疑似エンジン `fake` を起動設定で切り替え、独立 Compose プロファイル `translate` で運用する。

## 対象範囲

- 対象
    - `sincromisor-server/speech-translator/` の FastAPI / Uvicorn プロセス、設定境界、Consul 登録、死活確認、推論ワーカー、エンジン境界（`livoice` / `fake`）
    - 声色参照（自分の声追従・固定見本）およびモデル検証・配布条件・ログ秘匿規則
- 非対象
    - WebSocket メッセージの詳細スキーマ（[音声翻訳のWebSocket契約](../../contracts/speech-translator-websocket.md) を参照）
    - WebRTC シグナリング・Opus 変換・テロップ同期（[sincro-rtc設計](sincro-rtc.md) および [フロントエンドのRTC契約](../../contracts/frontend-rtc.md) を参照）
    - Compose 定義・保存領域の具体手順（[Docker Compose設計](../../infrastructure/compose.md)・[Consul設計](../../infrastructure/consul.md)・[保存領域設計](../../infrastructure/storage.md) で管理）

## 責務

- **プロセス入口と設定検証**: `sincro-config` 準拠の CLI 引数・環境変数を検証し、共通 JSONL ロガー（`probe_service="SpeechTranslator"`）と選択エンジンを初期化する。
- **Consul 登録と死活確認**: サービス名 `SpeechTranslator` で登録し、`GET /api/v1/SpeechTranslator/statuses` でエンジン準備完了状態とセッション占有状態を返す。正常終了時は登録を解除する。
- **WebSocket セッション調停**: 初期化検証、16 kHz モノラル s16le 生 PCM の 0.1 秒単位蓄積、遅延ヒステリシス判定、話し終えフラッシュ、増分テキスト抽出を担う。
- **排他推論ワーカー**: 単一ワーカースレッド上で推論セッションを直列実行し、先行セッションの後片付け完了待ちと `close()` の 1 回確実実行を保証する。
- **推論エンジン抽象**: 本番 `livoice` と開発・CI 用 `fake` を共通インターフェースで切り替え、通常モジュールの import 時点で `torch` や重みを読み込まない疎結合を保つ。

## 推論エンジンと声色参照

### エンジン種別

| `SINCRO_TRANSLATOR_ENGINE` | 実行基盤            | 用途と挙動                                                                         |
| -------------------------- | ------------------- | ---------------------------------------------------------------------------------- |
| `livoice`（本番既定）      | Linux + NVIDIA CUDA | 公式 PyTorch/CUDA 実装で `LIVoice-Simul-4B` を実行する。モデル不備時は起動失敗する |
| `fake`                     | CPU のみ（軽量）    | `torch`・重み不要。入力音声長に応じて決定的な訳文増分と 24 kHz テスト PCM を返す   |

`livoice` 指定時にモデル不備や初期化失敗が発生しても、`fake` へ暗黙フォールバックしない。

### 本番エンジン（`livoice`）とモデル配布条件

- **採用実装**: 公式リポジトリ [Tencent/LIVoice-Simul](https://github.com/Tencent/LIVoice-Simul) の固定コミット `3744e42bc8dee275a18905ac76632b5a3c290d4e` から推論に必要な最小範囲を隔離配置し、公式の `LICENSE` および `THIRD_PARTY_LICENSES.md`（CosyVoice / Matcha-TTS を含む）を保持する。パッケージ配置に合わせて上流の実行時 `sys.path` 変更を除去し、CosyVoice / Matcha-TTS も同梱パッケージとして導入する。また、`transformers 5.x` の版差による `Qwen3Model` / `Qwen3NextAttention` のキャッシュ引数名（`cache` / `past_key_values`）の違いを初期化時のシグネチャ判定で吸収する。
- **採用モデル**: Hugging Face [tencent/LIVoice-Simul-4B](https://huggingface.co/tencent/LIVoice-Simul-4B) の固定リビジョン `a132ea1882f9787da1471b8dc01e9df801d59fed` を使用する。
- **利用条件と配置方針**:
    - 推論コードは Apache-2.0、CosyVoice は Apache-2.0、Matcha-TTS は MIT。モデル重みはモデルカードの利用条件に従う。
    - モデル重みは Git 管理対象に含めず、ホストから読取専用マウントしたモデルディレクトリ（`SINCRO_TRANSLATOR_MODEL_DIR`）より読み込む。
    - 配布元ライセンスには利用規約同意および EU 域内利用を意図しない旨の条件が含まれるため、自動ダウンロードを強制せず、利用者が条件へ同意したうえで事前配置または認証トークン経由で取得する手順とする。
- **起動時検証**: `config.json` 欠如（`model_not_found`）、設定不正（`invalid_config`）、話者・プロンプト用 ONNX 欠如（`invalid_model`）を起動時に検知し、明確なエラー分類を記録して失敗終了する。
- **実行要件**: Linux + NVIDIA CUDA、bfloat16 対応 GPU、PyTorch・fla-core・torchao の CUDA 推論環境を必要とする。ルートの `speech-translator-cuda` 依存グループで導入する。通常の `speech-translator` グループと `full` には CUDA 推論依存を追加しない。
- **weight-only 量子化（オプトイン）**: `SINCRO_TRANSLATOR_QUANTIZATION` / `--quantization` で既定の `bf16` に加えて `thinker-int8`・`thinker-int4`・`int4`（いずれも `torchao` の weight-only 量子化、INT4 は `TILE_PACKED_TO_4D` / `TINYGEMM` / `group_size=128`）を選択できる。`thinker_model.lm_head` は `embed_tokens` と重み共有されているため除外し、12 GB 級 GPU での起動時 OOM を避けるため対象層を 1 モジュールずつ GPU へ移して量子化する。`int4` では形状制約のある `talker.llm_decoder`（6565×1024）のみ自動で `bf16` のまま残す。不正値や `torchao` 欠如時は `bf16` へ暗黙フォールバックせず起動失敗させる。
- **CUDA メモリー確保**: Dockerfile と Compose は `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` を設定し、VRAM の断片化を抑える。
- **アイドル時 CPU 退避**: `SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS` / `--idle-offload-seconds`（非負整数、既定 `300` 秒、`0` で常駐維持）により、起動完了またはセッション終了から無通信が続いた場合だけ、排他ロックと単一推論スレッド上でキャッシュ済み CUDA Graph・静的 KV 領域（`_thinker_static*`・`talker._decode_graphs`・`talker._trial_second_graph`）を破棄したうえでモデル本体と外付け声码器 `speech_decoder`（CosyVoice `flow` / `HiFT`）を CPU RAM へ退避し、CUDA 同期・GC・`empty_cache()` で VRAM を解放する。退避中も `GET /api/v1/SpeechTranslator/statuses` は HTTP `200`（`ready: true`）を維持する。待機中の接続が最後に離脱した場合もアイドル退避を再予約する。次のセッション開始時に GPU へ自動復帰し、復帰直後のセッション生成失敗時は CPU へロールバックする。CUDA Graph は新しい GPU 配置上で遅延再構築される（接続から `ready` までの所要時間は重み転送と CUDA Graph 再構築を合わせて `int4` / `thinker-int4` で約 6 秒、`bf16` で約 8〜9 秒目安であり、PCIe 帯域が狭い環境で `bf16` を使う場合は `sincro-rtc` の 10 秒 `ready` 上限へ近づくため `thinker-int4` / `int4` 併用または `0` での常駐維持を検討する）。PyTorch の CUDA コンテキスト（数百 MiB）は残存し、退避中はモデル分のホスト RAM（`bf16` 約 14 GiB、`thinker-int4` 約 9 GiB、`int4` 約 8 GiB）を保持する。ホスト RAM が厳しい環境や初回接続時の数秒の復帰待ちを避けたい環境では `0` を指定する。`fake` エンジン時は `torch` を読み込まず無操作とする。
- **対応方向**: 初期対応は `ja2en`、`en2ja`、`ja2ja`、`en2en` の 4 方向とし、モデル重みを再読込みせずセッション単位で方向と書き出ししきい値（各 0.2）を切り替える。

### 声色参照

| 初期化要求の `voice_sample` | 参照方式                 | 動作                                                                                                                                    |
| --------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `nil`（未指定）             | `RollingSourceReference` | 話者の直近入力音声から声色を逐次追従する（自分の声）                                                                                    |
| 1〜10 秒 PCM 指定           | `FixedReference`         | 見本全体から話者特徴を抽出し、20 ms 刻みで二乗和最大の最大 2 秒区間（2 秒未満は全体）からプロンプトを生成してセッション終了まで固定する |

`fake` は声色見本の通信形式のみ検証する。

固定見本の特徴抽出はセッション開始時に 1 回だけ実行し、不正な見本を会話開始前に検出する。

## インターフェース

- 外部通信契約: [音声翻訳のWebSocket契約](../../contracts/speech-translator-websocket.md)
- `GET /api/v1/SpeechTranslator/statuses`:
    - 準備完了時（HTTP `200`）: `{"worker_type": "SpeechTranslator", "ready": true, "engine": "livoice", "busy": false}`
    - エンジン準備完了後にHTTP待受を開始する。準備中または起動失敗時はHTTP応答を返さない。
- `POST /api/v1/SpeechTranslator/prewarm`:
    - 退避中エンジンの先読み復帰（`ensure_ready()`）を非同期予約し、完了後にアイドルタイマーを再武装する（`status`: `accepted` / `busy` / `noop`）。
- `POST /api/v1/SpeechTranslator/offload`:
    - 非稼働かつ `idle_offload_seconds > 0` のときだけ即時 CPU 退避を非同期予約する（稼働中・保守中は中断せず `busy`、退避無効時は `noop`）。

## 設定と配備

設定クラスは [process_argument.py](../../../../sincromisor-server/speech-translator/src/speech_translator/models/process_argument.py) を正本とする。既定の起動範囲 `full,chat` や `SINCRO_RECOGNIZER_LAYOUT` へ波及させず、独立プロファイル `translate` で起動する。

| 項目                 | 既定値 / 契約値                                                                           | 用途                                             |
| -------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Consul サービス名    | `SpeechTranslator`                                                                        | `sincro-rtc` からの探索先                        |
| 待受ポート           | `8009`（HTTP / WebSocket）                                                                | 既存サービス（8001〜8008）と競合しない専用ポート |
| Consul LAN gossip    | `8311`（TCP/UDP）                                                                         | ホスト共有エージェント `consul-agent` 用         |
| Compose プロファイル | `translate`（独立プロファイル）                                                           | 任意有効化。`bandog` 必須監視には含めない        |
| エンジン選択         | `SINCRO_TRANSLATOR_ENGINE`（`livoice` / `fake`）                                          | 本番 CUDA 推論と疑似エンジンの切替               |
| 量子化方式           | `SINCRO_TRANSLATOR_QUANTIZATION`（既定 `bf16`、`thinker-int8` / `thinker-int4` / `int4`） | CUDA 推論の weight-only 量子化（オプトイン）     |
| 排他待機上限         | `SINCRO_TRANSLATOR_BUSY_TIMEOUT`（既定 3.0 秒）                                           | 先行セッションの後片付け完了を待つ上限           |
| アイドル時 CPU 退避  | `SINCRO_TRANSLATOR_IDLE_OFFLOAD_SECONDS`（既定 `300` 秒、`0` で無効）                     | 無通信時に GPU 重みを CPU RAM へ退避する待機秒数 |
| モデル配置先         | `SINCRO_TRANSLATOR_MODEL_DIR`                                                             | 事前配置した `LIVoice-Simul-4B` ディレクトリ     |

`sincro-rtc` 側の提供判定設定は `--translate-mode` / `SINCRO_TRANSLATE_MODE`（許容値 `off` / `auto` / `on`、バイナリ既定値 `off`、Compose サンプル既定値 `auto`）とする。

- `off`: `translate` を提供しない（`config.json` に含めず Offer は HTTP `422`）。
- `auto`: Consul 有効時に `SpeechTranslator?passing=true` を短い上限（500 ms 目安）で確認し、正常インスタンスが 1 件以上あるときのみ提供する。Consul 無効時や探索失敗時は安全に未提供扱いとし、`chat` / `sincro` へ影響させない。
- `on`: 常に提供する。Consul 有効時は `SpeechTranslator?passing=true` を優先探索し、Consul 無効時のみ `--translator-host` / `SINCRO_TRANSLATOR_HOST`（既定 `127.0.0.1`）および `--translator-port` / `SINCRO_TRANSLATOR_PORT`（既定 `8009`）へ接続する。

## 可観測性とログ秘匿

- 共通 JSONL ロガー（`SincromisorLoggerConfig`、`probe_service="SpeechTranslator"`）を使用し、同梱推論依存（CosyVoice 等）によるルートロガーへの DEBUG ログ過多出力を抑止する。
- セッション開始・終了・遅延遷移・失敗分類では `session_id`、`direction`、声色種別（`self` / `fixed`）、入力秒数、処理時間、`error_code` のみを記録する。
- **秘匿規則**: 訳文テキスト、入力音声、出力音声、声色見本データ、ファイル名は通常ログ・エラー応答・診断ログのいずれにも出力しない。

## 変更時の確認

- 同時に確認する対象
    - [音声翻訳のWebSocket契約](../../contracts/speech-translator-websocket.md)
    - `sincromisor-server/sincro-models/`（翻訳用モデルと固定データ）
    - `sincromisor-server/sincro-rtc/internal/translate/`
    - `compose/speech-translator.yml`、`examples/env/speech.env`（詳細調整は `advanced.env`、分散公開先は `distributed.env`）、`pyproject.toml`

## 参照

- [音声翻訳のWebSocket契約](../../contracts/speech-translator-websocket.md)
- [フロントエンドのRTC契約](../../contracts/frontend-rtc.md)
- [sincro-rtc設計](sincro-rtc.md)
- [Docker Compose設計](../../infrastructure/compose.md)
- [Consul設計](../../infrastructure/consul.md)
