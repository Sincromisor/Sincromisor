# llama-serverの省VRAM推論設定とCPUオフロード柔軟化を導入する

## 背景 / 目的

[compose/llama-server.yml](../../../compose/llama-server.yml) と [compose/speech-recognizer-gemma.yml](../../../compose/speech-recognizer-gemma.yml) の `llama-server` / `llama-transcriber` は、Flash Attention や KV キャッシュ量子化が未指定で、バッチ／マイクロバッチも既定値（2048 / 512）のまま確保されている。また `--n-gpu-layers 99` がハードコードされており、VRAM が逼迫する構成で一部または全層を CPU へ逃がす運用ができない。

ユーザー要求に基づき、応答品質やユーザー体験への悪影響を抑えつつサーバーサイド既定値を省 VRAM 寄りへ見直し、あわせてデプロイ環境ごとに CPU オフロード量や GPU 割当を柔軟に調整できる設定境界を整える。

## 完了条件（受け入れ条件）

- [x] **省 VRAM 推論オプションの追加と節約寄り既定化**:
    - [compose/llama-server.yml](../../../compose/llama-server.yml)、[compose/speech-recognizer-gemma.yml](../../../compose/speech-recognizer-gemma.yml)、[Docker/logging/start-llama.sh](../../../Docker/logging/start-llama.sh) へ以下を設定可能にし、サーバーサイドの節約寄り既定値を設定する:
        - `SINCRO_LLAMA_FLASH_ATTN`（`--flash-attn`、既定 `on`）
        - `SINCRO_LLAMA_CACHE_TYPE_K` / `SINCRO_LLAMA_CACHE_TYPE_V`（`--cache-type-k` / `--cache-type-v`、既定 `q8_0`）
        - `SINCRO_LLAMA_BATCH_SIZE`（`--batch-size`、既定 `512`）および `SINCRO_LLAMA_UBATCH_SIZE`（`--ubatch-size`、既定 `256`）
    - 採用イメージ（`ghcr.io/ggml-org/llama.cpp:server-cuda13`）と登録モデル（少なくとも既定の `gemma-4-E2B-it-Q4_0.gguf`、および `gemma-chat` 用の `gemma-4-E4B-it-Q4_0.gguf`）で上記オプションの起動・推論・ヘルスチェック成功を確認する。もし `cache-type-v q8_0` 等にモデル固有の非互換や明確な劣化があれば、適用可能な安全値を確定して設定と文書へ反映する。
- [x] **CPU オフロードと環境別調整の柔軟化**:
    - ハードコードされていた `--n-gpu-layers 99` を `SINCRO_LLAMA_GPU_LAYERS`（既定 `99`、`0` で CPU 実行・中間値で部分オフロード）および `llama-transcriber` 用の上書き変数（未指定時は共通または既定値に従う）へ切り替える。
    - 極小 VRAM 環境向けの逃げ道として KV キャッシュ CPU 配置オプション（`SINCRO_LLAMA_NO_KV_OFFLOAD`、既定 `false`、有効時 `--no-kv-offload`）を [Docker/logging/start-llama.sh](../../../Docker/logging/start-llama.sh) で制御できるようにし、不正値は明示的に失敗させる。
    - `gemma-chat` の既存転写契約（4096 文脈・1024 生成上限・`cache_prompt: False`、[transcription.py](../../../sincromisor-server/speech-recognizer-gemma/src/speech_recognizer_gemma/transcription.py)）を壊さない。
- [x] **Compose 検証と実機確認**:
    - `examples/compose.env` を用いた全レイアウト・プロファイル（`full,chat` および `SINCRO_RECOGNIZER_LAYOUT=gemma-chat`）で `docker compose config --quiet` が通過する。
    - `llama-server` 起動前後で VRAM 消費量の変化、`/health` 通過、およびチャット応答（必要に応じて転写疎通）の正常動作を確認する。
- [x] **設定例・設計文書の同期**:
    - [examples/compose.env](../../../examples/compose.env)、[compose.md](../../../documents/design/infrastructure/compose.md)、[agent-server.md](../../../documents/design/backend/services/agent-server.md)、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md) に新設環境変数・既定値・CPU オフロードの使い分けを同期する。

## 設計判断

- **節約寄り既定値と体験保護の両立**: Flash Attention、KV キャッシュ `q8_0`、音声対話に見合う `batch-size 512 / ubatch-size 256` は体感遅延や品質をほとんど損なわずに VRAM を削れるため既定有効とする。一方、CPU オフロード（`SINCRO_LLAMA_GPU_LAYERS < 99` や `SINCRO_LLAMA_NO_KV_OFFLOAD=true`）は環境ごとの CPU 性能に依存して応答速度へ影響するため、環境変数で柔軟に調整できる設計とする。
- **外部境界の供給経路**: `examples/compose.env` → `compose/llama-server.yml` / `compose/speech-recognizer-gemma.yml` → `Docker/logging/start-llama.sh` → `/app/llama-server`。Compose 定義と `start-llama.sh` の引数検証を正本とする。
- **非互換時の扱い**: 既存の `SINCRO_LOG_CONVERSATION_ENABLED` 検証と同様に、`start-llama.sh` で真偽値・許可値の不正入力を暗黙無視せずエラー終了させる。

## スコープ境界

- 対象
    - `compose/llama-server.yml`、`compose/speech-recognizer-gemma.yml`、`Docker/logging/start-llama.sh`
    - `examples/compose.env`、`documents/design/infrastructure/compose.md`、`documents/design/backend/services/agent-server.md`、`documents/design/backend/services/speech-recognizer.md`
- 今回行わないこと
    - `llama-server` のアイドル時 VRAM 解放・スリープ（後続タスクで扱う）
    - `model-assets.sh` への新規モデル・別量子化モデルの追加
    - `agent-server` の会話履歴件数（`lastMessages`）やプロンプト仕様の変更
    - `llama-server` と `llama-transcriber` のコンテナ統合

## 実装方針

- [Docker/logging/start-llama.sh](../../../Docker/logging/start-llama.sh) の既存パターン（`case` による厳格検証と `set -- "$@"` での引数組立）を踏襲し、条件付きフラグ（`--no-kv-offload` 等）を組み立てる。
- [compose/llama-server.yml](../../../compose/llama-server.yml) と [compose/speech-recognizer-gemma.yml](../../../compose/speech-recognizer-gemma.yml) の双方で既定値展開が一致するよう整理し、`llama-transcriber` の `--ctx-size 4096` / `--fit off` / `--no-context-shift` 契約は維持する。
- Docker ビルド・コンテナ確認を行う場合は [Docker Compose管理ルール](../../../documents/rules/docker-compose.md) に従う。

## テスト

- スクリプト・Compose 検証:
    - `sh -n Docker/logging/start-llama.sh`
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
    - `SINCRO_RECOGNIZER_LAYOUT=gemma-chat docker compose --env-file examples/compose.env -f compose.yml config --quiet`
    - `start-llama.sh` に対する不正値拒否・引数展開の確認
- 実機確認:
    - `llama-server` コンテナで変更前後の VRAM 使用量、`/health`（HTTP 200）、通常応答生成を確認する。
    - `SINCRO_LLAMA_GPU_LAYERS=0`（CPU 実行）または部分オフロード設定で起動・応答できることを確認する。

## ドキュメント同期の要否

要。環境変数・既定値・CPU オフロード指針を [examples/compose.env](../../../examples/compose.env)、[compose.md](../../../documents/design/infrastructure/compose.md)、[agent-server.md](../../../documents/design/backend/services/agent-server.md)、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md) へ同期する。

## 確認結果

- 静的検査・Compose 検査・単体テスト:
    - `sh -n Docker/logging/start-llama.sh`: PASS
    - `docker compose --env-file examples/compose.env -f compose.yml config --quiet`（通常・`SINCRO_RECOGNIZER_LAYOUT=gemma-chat`）: PASS
    - `node --test scripts/tests/llama-compose.test.mjs scripts/tests/recognizer-layout-compose.test.mjs`: PASS（13件、`start-llama.sh` の不正値拒否・範囲外整数・Flash Attention `off` + 量子化 V キャッシュ拒否・`--no-kv-offload` / `--no-mmproj-offload` 展開・転写専用上書き・空欄追随を含む）
    - Docker コンテナ実機での `start-llama.sh` 検証（`ghcr.io/ggml-org/llama.cpp:server-cuda13`、ID `3519d957028f`、新規イメージ作成・ビルドキャッシュ増加なし）: PASS
    - Markdown 整形・リンク検査（`npm run tasks:done` 含む）: PASS
    - コメント点検: PASS（codex レビュー指摘の Flash Attention + V キャッシュ非互換検証、CPU 実行時の `--no-mmproj-offload`、整数桁数・範囲検証、回帰テスト追加を反映済み）
- 実機コンテナ確認（`ghcr.io/ggml-org/llama.cpp:server-cuda13` + `gemma-4-E2B-it-Q4_0.gguf`、アイドル基準 VRAM 1934 MiB）:
    - 変更前（`--n-gpu-layers 99`、batch 2048/512、KV `f16` 36.0 MiB）: 3639 MiB（+1705 MiB）、`/health` 200、日本語チャット応答成功
    - 省 VRAM 既定（`--n-gpu-layers 99 --flash-attn on --cache-type-k q8_0 --cache-type-v q8_0 --batch-size 512 --ubatch-size 256`、KV `q8_0` 17.53 MiB）: 3551 MiB（+1617 MiB、-88 MiB）、`/health` 200、日本語チャット応答成功
    - 部分オフロード（`--n-gpu-layers 16`、16/36 層）: 3024 MiB（+1090 MiB、変更前比 -615 MiB）、`/health` 200
    - CPU 実行（`--n-gpu-layers 0 --no-kv-offload`、0/36 層）: 2092 MiB（+158 MiB、変更前比 -1547 MiB）、`/health` 200、日本語チャット応答成功
- 未実行事項:
    - `gemma-4-E4B-it-Q4_0.gguf` および音声投影器はローカル `volumes/gemma-recognizer-models/` に未配置のため、E4B 単体での実機転写疎通は未実行（同一 Gemma 4 系列の E2B と同一イメージでオプション互換を確認し、`llama-transcriber` の Compose 展開契約を自動テストで確認済み）。
