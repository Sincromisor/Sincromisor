# gemma-chat構成とSINCRO_LLAMA_AUDIO_PROBEを撤去する

## 背景 / 目的

マルチモーダル音声認識の比較検証で導入した `gemma-chat`（CPU 暫定字幕 Kodama ＋ 転写専用 `llama-transcriber` による Gemma 4 E4B 確定転写）は、比較の結果として配布既定に不採用となった後も Compose・Go・Consul・設定例へ残っている。結果として `chat` プロファイル併用時に Gemma 4 が二重常駐する複雑な構成や、本番利用経路のない実験用フラグ `SINCRO_LLAMA_AUDIO_PROBE` がデプロイ担当者・利用者の混乱要因になっている。

本タスクでは `gemma-chat` 一式および `SINCRO_LLAMA_AUDIO_PROBE` を撤去し、構成・設定・ドキュメントを簡素化する。

## 完了条件（受け入れ条件）

- [x] **`gemma-chat` サービス・レイアウト・実装の撤去**:
    - `sincromisor-server/speech-recognizer-gemma/`、`Docker/speech-recognizer-gemma/`、`compose/speech-recognizer-gemma.yml`、`compose/recognizer-layouts/gemma-chat.yml` を削除する。
    - [compose.yml](../../../compose.yml)、[compose/distributed.yml](../../../compose/distributed.yml)、[pyproject.toml](../../../pyproject.toml)、`uv.lock`、各 Python サービスの `Dockerfile`、`sincro-config` のログ設定から `speech-recognizer-gemma` / `llama-transcriber` / `transcriber-model-initializer` / `consul-agent-recognizer-gemma` への参照を削除する。
    - `sincro-rtc`（[recognizer_layout.go](../../../sincromisor-server/sincro-rtc/internal/config/recognizer_layout.go)、`flags.go`、`discovery/resolver.go`、関連テスト・`rtc-mode-layouts.json`）および [Docker/consul/bandog.sh](../../../Docker/consul/bandog.sh) と [scripts/docker-images-audit.mjs](../../../scripts/docker-images-audit.mjs) から `gemma-chat` / `SpeechRecognizerGemma` を削除する。
- [x] **`SINCRO_LLAMA_AUDIO_PROBE` と `mmproj` 読み込み経路の撤去**:
    - [compose/llama-server.yml](../../../compose/llama-server.yml)、[compose/initializer.yml](../../../compose/initializer.yml)、[Docker/logging/start-llama.sh](../../../Docker/logging/start-llama.sh)、[Docker/service-initializer/initialize.sh](../../../Docker/service-initializer/initialize.sh)、[Docker/service-initializer/model-assets.sh](../../../Docker/service-initializer/model-assets.sh) から `SINCRO_LLAMA_AUDIO_PROBE` と投影器（`mmproj`）の取得・検証・起動引数分岐を削除する。
    - `llama-server` は返答用テキスト LLM 専用として `--no-mmproj` を維持し、モデルファイルと API 別名の固定ハッシュ検証は維持する。
- [x] **設定例・設計文書の同期**:
    - [examples/compose.env](../../../examples/compose.env) から `SINCRO_GEMMA_RECOGNIZER_*`、`SINCRO_LLAMA_TRANSCRIBER_*`、`SINCRO_LLAMA_AUDIO_PROBE`、および `gemma-chat` 説明を削除する。
    - [compose.md](../../../documents/design/infrastructure/compose.md)、[consul.md](../../../documents/design/infrastructure/consul.md)、[storage.md](../../../documents/design/infrastructure/storage.md)、[logging.md](../../../documents/design/infrastructure/logging.md)、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[text-processor.md](../../../documents/design/backend/services/text-processor.md)、[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)、[frontend-rtc.md](../../../documents/design/contracts/frontend-rtc.md)、[multimodal-asr/README.md](../../../documents/migration/multimodal-asr/README.md) を同期し、`gemma-chat` 撤去と廃止理由を反映する。
- [x] **対象検査の通過**:
    - 残存レイアウトで Compose 構成検証、シェルスクリプト構文検査、Node スクリプトテスト、Go テスト、Python 静的検査・対象テスト、Markdown 整形・リンク検査が通過する。

## 設計判断

- **破壊的変更の明示**: `SINCRO_RECOGNIZER_LAYOUT=gemma-chat`、環境変数 `SINCRO_GEMMA_RECOGNIZER_*`・`SINCRO_LLAMA_TRANSCRIBER_*`・`SINCRO_LLAMA_AUDIO_PROBE`、および分散公開ポート `8007`（Consul gossip `8323`）は削除する。既存の返答モデル切替（`gemma-4-E2B-it` / `gemma-4-E4B-it` / `Qwen3-14B`）と固定ハッシュ検証は維持する。
- **既存ボリュームの扱い**: `volumes/gemma-recognizer-models` 等の既存ホスト保存領域は自動削除せず、文書で不要となった旨を案内する。
- **比較ツールとの分離**: `utils/asr-comparison/` 内の参照は別タスク（`task-261220192338-remove-asr-comparison-tools`）で丸ごと撤去するため、本タスクでは編集しない。

## スコープ境界

- 対象
    - `gemma-chat` 関連のサービス・Compose・Dockerfile・Go・Python・Consul/bandog・テスト・設計文書・設定例
    - `SINCRO_LLAMA_AUDIO_PROBE` 関連の Compose・初期化/起動スクリプト・テスト・設定例
- 今回行わないこと
    - `hybrid` レイアウトの撤去（後続 `task-261220192328-remove-hybrid-recognizer-layout` で実施）
    - ReazonSpeech（`nemo`）モデル選択の撤去（別タスク `task-261220192334-remove-reazonspeech-model-option` で実施）
    - `utils/asr-comparison/` および `agent-server/probes/` の撤去（別タスク `task-261220192338-remove-asr-comparison-tools` で実施）

## 実装方針

- `rg` で `gemma-chat` / `speech-recognizer-gemma` / `SpeechRecognizerGemma` / `llama-transcriber` / `transcriber-model-initializer` / `SINCRO_GEMMA_RECOGNIZER` / `SINCRO_LLAMA_TRANSCRIBER` / `SINCRO_LLAMA_AUDIO_PROBE` の参照箇所を漏れなく確認し、`tasks/`（過去記録）と `utils/asr-comparison/` を除く全参照を整理する。
- `pyproject.toml` から `speech-recognizer-gemma` メンバー・依存グループを削除したうえで `uv lock` を実行し、`uv.lock` を整合させる。
- 各サービスの `Dockerfile` にある `COPY ./sincromisor-server/speech-recognizer-gemma/...` を漏れなく削除する。

## テスト

- シェル構文・Compose 解決:
    - `sh -n Docker/logging/start-llama.sh Docker/service-initializer/initialize.sh Docker/service-initializer/model-assets.sh Docker/consul/bandog.sh`
    - 残存レイアウト（`current` / `cpu-chat` / `hybrid`）で `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
- Node テスト:
    - `node --test scripts/tests/llama-compose.test.mjs scripts/tests/recognizer-layout-compose.test.mjs scripts/tests/service-initializer.test.mjs scripts/tests/bandog-consul.test.mjs scripts/tests/docker-images-audit.test.mjs`
- Go テスト:
    - `cd sincromisor-server/sincro-rtc && go test ./internal/config/... ./internal/pipeline/... ./internal/signaling/...`
- Python 検査:
    - `uv run --offline --locked --group dev ruff check sincromisor-server/sincro-config`
    - `uv run --offline --locked --group dev pytest sincromisor-server/sincro-config/tests`
- Markdown 整形・リンク検査:
    - 変更対象ファイルへの `node_modules/.bin/prettier --check` と `npm run tasks:fixlinks -- --check`

## ドキュメント同期の要否

要。完了条件に挙げた `examples/compose.env` と設計文書群（`compose.md` / `consul.md` / `storage.md` / `logging.md` / `speech-recognizer.md` / `text-processor.md` / `audio-pipeline-websocket.md` / `frontend-rtc.md` / `multimodal-asr/README.md`）を同期する。

## 実施・確認結果

- `sincromisor-server/speech-recognizer-gemma/`、`Docker/speech-recognizer-gemma/`、`compose/speech-recognizer-gemma.yml`、`compose/recognizer-layouts/gemma-chat.yml` を削除し、`compose.yml` / `compose/distributed.yml` / 各 Dockerfile / `pyproject.toml` / `uv.lock` / `sincro-rtc` / `bandog.sh` / `sincro-config` / `scripts/docker-images-audit.mjs` / 設定例 / 設計文書群から `gemma-chat` と `SINCRO_LLAMA_AUDIO_PROBE`（`mmproj` 分岐）を撤去した。
- 確認結果:
    - `sh -n`（`start-llama.sh` / `initialize.sh` / `model-assets.sh` / `bandog.sh`）および残存 3 レイアウト（`current` / `cpu-chat` / `hybrid`）の `docker compose config --quiet`: PASS
    - `node --test`（`llama-compose.test.mjs` / `recognizer-layout-compose.test.mjs` / `docker-images-audit.test.mjs`）: 17/17 PASS
    - `Docker/service-initializer/initialize.sh` の `llama` 資産検証: ローカル `sh` で E2B / E4B / Qwen3-14B の別名不一致・破損・未登録ファイル拒否を確認（PASS）
    - `sincro-rtc`: `go test ./internal/config/... ./internal/pipeline/... ./internal/signaling/...`: PASS
    - `sincro-config`: 変更対象 2 ファイルの `ruff check` PASS、`pytest sincromisor-server/sincro-config/tests/test_json_logging.py` 24/24 PASS
    - Markdown Prettier 整形および `npm run tasks:fixlinks -- --check`: PASS
    - 未実行: `service-initializer.test.mjs` の実コンテナ実行ケースと `bandog-consul.test.mjs`（Docker デーモン未接続環境のため）
