# hybridレイアウトを撤去し認識器配置をcurrentとcpu-chatへ整理する

## 背景 / 目的

現在 `SINCRO_RECOGNIZER_LAYOUT` には `current`・`cpu-chat`・`hybrid` が並存しているが、GPU 認識器（Parakeet）側で発話中のみ CPU（Kodama）へ委譲する `SINCRO_RECOGNIZER_PARTIAL_MODE=cpu` とアイドル時 CPU 退避が導入されたため、`chat` と `sincro` で 2 つの認識サービスおよび 2 つの Consul Agent を同時常駐させる `hybrid` レイアウトの必要性が薄れている。

本タスクでは `hybrid` レイアウトを撤去し、認識器配置を `current`（GPU 認識器で `chat` / `sincro` を提供）と `cpu-chat`（CPU 認識器で `chat` のみを提供）の 2 択へ整理して、デプロイ時の構成選択を明確にする。

## 完了条件（受け入れ条件）

- [x] **`hybrid` レイアウト定義と監視・制御分岐の撤去**:
    - `compose/recognizer-layouts/hybrid.yml` を削除する。
    - `sincro-rtc`（[recognizer_layout.go](../../../sincromisor-server/sincro-rtc/internal/config/recognizer_layout.go)、`flags.go`、関連テスト・`rtc-mode-layouts.json`）から `hybrid` を削除し、未知のレイアウト指定時は引き続きエラーで拒否する。
    - [Docker/consul/bandog.sh](../../../Docker/consul/bandog.sh)、[scripts/docker-images-audit.mjs](../../../scripts/docker-images-audit.mjs)、および各テスト（`bandog-consul.test.mjs`、`recognizer-layout-compose.test.mjs`、`docker-images-audit.test.mjs`）から `hybrid` を削除する。
- [x] **設定例・設計文書の同期**:
    - [examples/compose.env](../../../examples/compose.env) の `SINCRO_RECOGNIZER_LAYOUT` 説明を `current` と `cpu-chat` の 2 択へ更新する。
    - [compose.md](../../../documents/design/infrastructure/compose.md)、[consul.md](../../../documents/design/infrastructure/consul.md)、[speech-recognizer.md](../../../documents/design/backend/services/speech-recognizer.md)、[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)、[frontend-rtc.md](../../../documents/design/contracts/frontend-rtc.md)、[multimodal-asr/README.md](../../../documents/migration/multimodal-asr/README.md) から `hybrid` を撤去し、GPU 負荷抑制時は `current` ＋ `SINCRO_RECOGNIZER_PARTIAL_MODE=cpu` または `cpu-chat` を選ぶ案内へ統一する。
- [x] **対象検査の通過**:
    - `current` と `cpu-chat` の 2 レイアウトで Compose 構成検証、Node テスト、Go テスト、Markdown 整形・リンク検査が通過する。

## 設計判断

- **破壊的変更の明示**: `SINCRO_RECOGNIZER_LAYOUT=hybrid` は削除する。既存の `current`（既定）と `cpu-chat` の契約・ポート・Consul サービス名（`SpeechRecognizer` / `SpeechRecognizerCPU`）は維持する。
- **独立 CPU サービス `speech-recognizer-cpu` の維持**: GPU 非搭載・省 GPU 環境向けの `cpu-chat` オプションは継続提供するため、`speech-recognizer-cpu` サービスおよび `compose/speech-recognizer-cpu.yml` は維持する。

## スコープ境界

- 対象
    - `compose/recognizer-layouts/hybrid.yml` の削除
    - `sincro-rtc`、`Docker/consul/bandog.sh`、`scripts/docker-images-audit.mjs`、テスト、設定例、設計文書からの `hybrid` 参照削除
- 今回行わないこと
    - `cpu-chat` レイアウトおよび `speech-recognizer-cpu` の撤去
    - `SINCRO_RECOGNIZER_PARTIAL_MODE` の変更

## 実装方針

- 先行タスク `task-261220192322-remove-gemma-chat-and-audio-probe` の完了後、`ParseRecognizerLayout` を `current` / `cpu-chat` の 2 分岐へ簡素化する。
- `sincro-rtc` の `gpu_coordinator_test.go` や `http_update_test.go` に `hybrid` 前提のテストケースがある場合は、2 レイアウト前提へ更新する。

## テスト

- シェル・Compose 検証:
    - `sh -n Docker/consul/bandog.sh`
    - `SINCRO_RECOGNIZER_LAYOUT=current` / `cpu-chat` の両方で `docker compose --env-file examples/compose.env -f compose.yml config --quiet`
- Node テスト:
    - `node --test scripts/tests/recognizer-layout-compose.test.mjs scripts/tests/bandog-consul.test.mjs scripts/tests/docker-images-audit.test.mjs`
- Go テスト:
    - `cd sincromisor-server/sincro-rtc && go test ./internal/config/... ./internal/pipeline/... ./internal/signaling/...`
- Markdown 整形・リンク検査:
    - 変更対象ファイルへの `node_modules/.bin/prettier --check` と `npm run tasks:fixlinks -- --check`

## ドキュメント同期の要否

要。`examples/compose.env` および完了条件に挙げた設計文書群から `hybrid` を削除し、2 択構成へ同期する。

## 実施・確認結果

- `compose/recognizer-layouts/hybrid.yml` を削除し、`sincro-rtc`（`recognizer_layout.go` / `flags.go` / テスト / `rtc-mode-layouts.json`）、`Docker/consul/bandog.sh`、`scripts/docker-images-audit.mjs`、テスト、`examples/compose.env`、関連設計文書から `hybrid` を撤去した。
- 確認結果:
    - `sh -n Docker/consul/bandog.sh` および `current` / `cpu-chat` 2 レイアウトの `docker compose config --quiet`: PASS
    - `node --test scripts/tests/recognizer-layout-compose.test.mjs scripts/tests/docker-images-audit.test.mjs`: 10/10 PASS
    - `sincro-rtc`: `go test ./internal/config/... ./internal/pipeline/... ./internal/signaling/...`: PASS
    - Markdown Prettier 整形および `npm run tasks:fixlinks -- --check`: PASS
    - 未実行: `bandog-consul.test.mjs`（Docker デーモン未接続環境のため）
