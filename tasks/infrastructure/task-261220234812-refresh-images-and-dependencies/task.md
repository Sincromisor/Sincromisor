# コンテナイメージ・依存ライブラリの更新と固定方式の見直し

## 背景 / 目的

2026-12-20 時点で固定されているコンテナイメージ・ツールチェーン・依存ライブラリ・ハッシュ固定資材を棚卸しし、サプライチェーン攻撃対策として公開から 7 日以上経過した安定版（2026-12-13 以前）へ更新する。あわせて、ハッシュ値やパッチ版への過度な固定によって不具合修正やセキュリティ更新が取り残される箇所を見直す。

## 更新結果

### コンテナイメージ・ツールチェーン

| 対象                                     | 更新前                             | 更新後                                    | 公開日（経過日数）    |
| ---------------------------------------- | ---------------------------------- | ----------------------------------------- | --------------------- |
| `hashicorp/consul`                       | `2.1.0`                            | `2.1.1`                                   | 2026-12-01 (19.2d)    |
| `caddy` / `caddy` (`-alpine`)            | `2.11.7`                           | `2.11.9`                                  | 2026-11-05 (45.9d)    |
| `chrislusf/seaweedfs`                    | `4.48`                             | `4.57`                                    | 2026-12-07 (13.0d)    |
| `curlimages/curl`                        | `8.23.0`                           | `8.24.0`                                  | 2026-12-09 (11.6d)    |
| `bluenviron/mediamtx`                    | `1.21.2`                           | `1.22.1`                                  | 2026-12-03 (17.6d)    |
| `victoriametrics/victoria-logs`          | `v1.53.0`                          | `v1.56.0`                                 | 2026-12-11 (9.8d)     |
| `timberio/vector`                        | `0.60.0-debian`                    | `0.63.0-debian`                           | 2026-11-30 (20.2d)    |
| `redis`                                  | `8.10.2`                           | `8.12.2`                                  | 2026-12-08 (12.6d)    |
| `node` (frontend / rtc builder)          | `26.12.1` + `npm@11.21.1`          | `26.15.1`（脆弱性対応、同梱 npm 11.21.3） | 2026-12-17 (3.3d)     |
| `nvidia/cuda` (`nemo` / `translator`)    | `13.0.3-cudnn-runtime-ubuntu24.04` | `13.5.1-cudnn-runtime-ubuntu24.04`        | 2026-12-09 (11.1d)    |
| Silero VAD ONNX (`extractor` / frontend) | `v6.2`（`be95df91`）               | `v6.3`（公式リリースタグ + SHA-256）      | 2026-11-23 (27.6d)    |
| `node` (agent-server)                    | `24.22.1-bookworm-slim`            | `24.24.0-bookworm-slim`                   | 2026-12-07 (13.9d)    |
| `golang` (`sincro-rtc` / `log-observer`) | `1.26.10-bookworm`                 | `1.27.5-bookworm`                         | 2026-12-08 (12.0d)    |
| `python` (`voicevox`)                    | `3.14.9-slim-bookworm`             | `3.14.11-slim-bookworm`                   | 2026-12-08 (12.0d)    |
| `ghcr.io/astral-sh/uv` (全 8 Dockerfile) | `0.13.5`                           | `0.13.15`                                 | 2026-12-12 (8.5d)     |
| VOICEVOX Engine / Resource / VVM         | `7ebc2334` / `37c26537` / `0.17.0` | `0.26.2` / `0.26.1` / `0.17.1`            | 2026-11-14 (36.5d) 他 |

### 依存ライブラリ

| 対象              | 主な更新（2026-12-13 以前の公開版）                                                                                                                                                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ルート共通        | `@biomejs/biome` 2.6.11、`@playwright/test` 1.66.0、`@playwright/cli` 0.1.26、`@types/node` 26.6.12、`prettier` 3.10.2                                                                                                                                                                                                     |
| フロントエンド    | `@mediapipe/tasks-vision` 1.4.0、`@types/react` 19.3.3、`@vitejs/plugin-react` 6.3.1、`hls.js` 1.7.5、`vite` 8.4.2、`vitest` 5.1.2                                                                                                                                                                                         |
| AgentServer       | `@mastra/core` 1.89.0、`@mastra/deployer` 1.89.0、`@mastra/editor` 0.18.1、`@mastra/libsql` 1.34.0、`@mastra/loggers` 1.3.12、`@mastra/mcp` 2.13.0、`@mastra/memory` 1.44.0、`mastra` 1.43.0、`tsx` 4.23.16、`@types/node` 24.19.5                                                                                         |
| Python            | `fastapi` 0.168.0、`uvicorn` 0.56.0、`pydantic` 2.14.4、`numpy` 2.5.5、`boto3`/`botocore` 1.44.23、`redis` 8.2.0、`py-consul` 1.9.0、`huggingface-hub` 2.7.0、`transformers` 5.27.1、`filelock` 4.5.3、`mediapipe` 1.4.0、`torch` 2.15.0（CUDA 13.2 / `triton` 3.9.0）、`lhotse` 2.0.1、`ruff` 0.17.7、`ty` 1.4.0 等 74 件 |
| Go (`sincro-rtc`) | Go `1.27.5`、`pion/webrtc/v4` v4.2.30、`pion/ice/v4` v4.4.10、`pion/interceptor` v0.1.53、`pion/transport/v5` v5.1.7、`pion/rtcp` v1.2.21、`pion/dtls/v3` v3.1.16、`pion/sctp` v1.12.3、`pion/turn/v5` v5.1.4、`coder/websocket` v1.8.16、`x/crypto` v0.61.0、`x/net` v0.65.0、`x/sys` v0.51.0、`x/image` v0.49.0          |

`uvicorn 0.56.0` で `get_path_with_query_string` が標準 ASGI 項目 `raw_path` を必須参照するようになったため、`sincromisor-server/sincro-config/tests/test_json_logging.py` のモック ASGI スコープへ `raw_path` を補完した。`@biomejs/biome` 2.6.11 の整形規約変更に合わせてフロントエンド 24 ファイルを再整形した。

## ハッシュ固定・厳密固定の見直し結果

- **コンテナイメージの `@sha256:` ダイジェスト**: `task-261206001516-container-image-governance` で撤廃済みであり、残存がないことを再確認した。
- **コンテナイメージのバージョンタグ粒度とクールダウン**: 浮動マイナー／メジャー指定（`redis:8`、`node:24-bookworm-slim` 等）は上流公開直後の未熟成版を即時取得してクールダウンを迂回するうえ、`curlimages/curl`・`victoria-logs`・`vector`・`seaweedfs`・`nvidia/cuda` には浮動マイナータグが存在しない。OS・ローリング系（`ubuntu:24.04`、`ubuntu:26.04`、`ghcr.io/ggml-org/llama.cpp:server-cuda13`）はチャネルタグを維持し、アプリ・ランタイム系は具体バージョンタグ + `renovate.json` への `minimumReleaseAge: "7 days"` 追加で「クールダウン確保」と「脆弱性・不具合の継続追従」を両立させた。また、`renovate.json` の `nvidia/cuda` 除外理由を実態（PyTorch CUDA ランタイム・GPU ドライバー整合の計画更新対象）へ修正し、`Dockerfile.builder` も対象パターンへ加えた。
- **VOICEVOX の Git コミットハッシュ固定解除**: `Docker/voicevox/Dockerfile` で不透明な 40 桁コミットハッシュ固定だった `voicevox_engine`（`7ebc2334...`）と `voicevox_resource`（`37c26537...`）を公式リリースタグ（`ENGINE_VERSION=0.26.2`、`RESOURCE_VERSION=0.26.1`）へ切り替え、解決コミット SHA はビルド時に `ENGINE_REVISION` へ記録する方式とした。また `Docker/voicevox/python-runtime.patch` の Python 要求を厳密パッチ固定 `==3.14.9` からマイナー範囲 `>=3.14,<3.15` へ緩和した。
- **Node.js / npm・パッケージ宣言の厳密固定緩和**: ルート `package.json` の `engines.node`/`engines.npm` と `scripts/check-node-version.mjs` をパッチ厳密一致からメジャー系列範囲（`>=26.12.1 <27` / `>=11.21.1 <12`）へ緩和し、`Docker/sincro-frontend/Dockerfile`・`Docker/sincro-rtc/Dockerfile` の冗長な `npm@11.21.1` 上書きを削除した。ルート `package.json` の `@playwright/cli`・`@playwright/test`・`@types/node`、および `agent-server/package.json` の非 Mastra 依存（`zod`・`tsx`・`typescript`・`@types/node`・`@libsql/client`）を `^` 範囲指定へ変更した（実体は各ロックファイルで固定）。
- **モデル重み・配布バイナリの SHA-256 検証（維持）**: HuggingFace モデル重み（`model-assets.sh`、`speech-extractor/model_assets.py`、`speech-recognizer-cpu/model_assets.py`、`parakeet_asset.py`）や GitHub Release バイナリ（VOICEVOX Core / ONNX Runtime / `0.vvm`、Bazelisk、Mecari モデル）の SHA-256 は改ざん・破損検知の完全性検証であり、モデル重みはサイレントな品質劣化を避けるため revision + SHA-256 検証を維持した。`google/mecari` はソース側リリースタグが存在しないためコミット指定を維持した。

## 更新を見送った項目と理由

- **クールダウン（7 日）未満のため見送り**: `seaweedfs 4.58` (6.1d)、`vector 0.64.0` (6.2d)、`uv 0.13.16〜0.14.0` (3.0–4.8d)、`prettier 3.10.3` (6.8d)、`vite 8.4.4` (5.5d)、`@types/react 19.3.4` (6.2d)、`typescript 7.1.2` (3.1d)、`@playwright/test 1.66.1` / `cli 0.1.27` (3.0d)、`@mediapipe/tasks-vision 1.5.0` (2.2d)、Mastra `1.90.0`〜`1.91.0` 等 (2.9–3.4d)、`coder/websocket v1.8.17` (2.5d)、`pion/opus v0.2.0` (6.1d)、`golang.org/x/crypto v0.62.0` (5.2d)、`google/mecari` `models-20261217` / `00416d6d` (3.3–3.4d)。なお `node 26.15.1` は脆弱性対応のため明示指定で適用した。
- **ベータ依存回避のため見送り**: `wandb 0.31.3`（ベータ依存 `cwevals 0.0.1b3` を追加するため `0.30.0` を維持）。
- **変更なし／最新済み**: `busybox:1.38.0-uclibc`、`bazelisk v1.31.0`、VOICEVOX Core `0.17.1` / ONNX Runtime `1.23.2`、Gemma 4 E2B/E4B・Qwen3-14B・Smart Turn v3.2・Kodama・Parakeet の各モデル重み（Gemma 4 E2B は後続コミットでも GGUF の SHA-256 同一）。

## 確認結果

- フロントエンド: `npm run check`（Biome 2.6.11 + Prettier 3.10.2）、`npm run build`（Vite 8.4.2 + TypeScript 型検査）、単体テスト（Vitest 5.1.2、全 1052 テスト通過・3 省略；並列負荷でタイムアウトした 2 ファイルも単独再実行で 24/24 通過を確認）が成功。
- AgentServer: `npm run check`、`npm test`（13/13 通過）、`npm run build`（Studio 同梱ビルド + `preserve-dependency-overrides.mjs` による MCP client/server `2.4.0`・`readdir-glob 4.0.0` 維持を確認）が成功。
- Python: `uv lock --no-config --check`、`uv sync --no-config --locked --group dev --group full`、`ty check .`（未導入の任意評価グループ `mediapipe.tasks` 3 件を除き 0 件）、`pytest sincromisor-server`（701 通過・8 省略。`test_websocket_lifecycle.py` の `VoiceSynthesizerProcess` 4 件は変更前から存在するモック設定の `query_source` 欠落による失敗であり今回の更新とは無関係）が成功。
- Go: `go mod verify`、`go test ./...`（全パッケージ通過）、`go build ./cmd/sincro-rtc`、`Docker/logging/observer` 単体テスト（4/4 通過）が成功。
- インフラ／Compose／スクリプト: `docker compose --env-file examples/compose.env -f compose.yml config --quiet`（既定および `SINCRO_RECOGNIZER_LAYOUT=cpu-chat`）、`scripts/tests/` 22 件、`utils/setup-devenv/test.sh`、`VOICEVOX/voicevox_engine` タグ `0.26.2` に対する `streaming-ramp.patch` / `python-runtime.patch` の `git apply --check` が成功。
- Docker ビルド・Compose 実機確認:
    - フロントエンド型検査で参照される `sincromisor-server/sincro-rtc/assets/playback/default/synthesis.json` を `Docker/sincro-frontend/Dockerfile`・`Docker/sincro-rtc/Dockerfile` のビルド段階へ補完し、`speech-translator` を含む全 13 自作イメージのビルドに成功。
    - Compose を起動し、主要サービス（`agent-server`, `llama-server`, `sincro-frontend`, `sincro-rtc`, `speech-extractor`, `speech-recognizer`, `sincro-voicevox`, `text-processor`, `voice-synthesizer`, `sincro-redis`, `sincro-s3`, `vector`, `victoria-logs`, `log-router`）の healthy 稼働と Consul 登録を確認。
    - `VOICEVOX 0.26.2`（`streaming_synthesis`）→ `speech-extractor`（Silero VAD v6.3 + Smart Turn v3.2）→ `speech-recognizer`（CUDA 13.5.1 / PyTorch 2.15.0+cu132 / Triton 3.9.0 / lhotse 2.0.1）のエンドツーエンド実推論で日本語音声の確定認識を確認。
    - `sincro-frontend` からの Silero v6.3 ONNX 配信（SHA-256 一致）と、`speech-translator` コンテナ内の CUDA 13.5.1 / PyTorch 2.15.0+cu132 / Triton 3.9.0 / `silero-vad 6.3` による GPU BF16 演算スモークを確認（`volumes/translator-models` は権限 0700 のため実 LIVoice モデル読込みは未確認）。
- 未実行: GHCR へのイメージ公開、Playwright によるブラウザー統合試験、`speech-translator` の実 LIVoice モデル重みを用いた翻訳推論。

## 調査元

2026-12-20 に Docker Hub API、GitHub Releases / Commits API、HuggingFace Hub API、npm レジストリ、PyPI、Go モジュールプロキシ、`nodejs.org/dist/index.json`、`go.dev/doc/devel/release`、`endoflife.date` を参照した。
