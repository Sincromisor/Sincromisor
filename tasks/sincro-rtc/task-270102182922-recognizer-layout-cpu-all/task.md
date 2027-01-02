# CPU認識器でchatとsincroを併用するcpu-allレイアウトを追加する

## 背景 / 目的

[ADR-270102](../../../documents/design/decisions/ADR-270102-external-llm-separation-and-lite-chat.md) の要件として、GPU を持たない単一ホスト（メモリ 2GB 級 VPS を含む）で「キャラクターになる（`sincro`）」と「キャラクターと話す（`chat`）」を併用したい。

現行の `SINCRO_RECOGNIZER_LAYOUT` は `current`（GPU 両モード）、`cpu-chat`（CPU で `chat` のみ）、`cpu-sincro`（CPU で `sincro` のみ）の 3 種であり、CPU 認識器（TinyASR）で両モードを同時に提供する選択肢がない。

## 完了条件（受け入れ条件）

- [x] [recognizer_layout.go](../../../sincromisor-server/sincro-rtc/internal/config/recognizer_layout.go) と [flags.go](../../../sincromisor-server/sincro-rtc/internal/config/flags.go) が `cpu-all` を受理し、`RecognizerFor("chat")` と `RecognizerFor("sincro")` の両方で `SpeechRecognizerCPU` を返し、`ConversationModes()` が `["chat", "sincro"]` を返す。
- [x] `compose/recognizer-layouts/cpu-all.yml` を追加し、`speech-recognizer` を `recognizer-disabled`、`speech-recognizer-cpu` を `[full, backend]` として構成解決できる。
- [x] [bandog.sh](../../../Docker/consul/bandog.sh) が `cpu-all` で `SpeechRecognizerCPU` とチャット関連サービス（`worker` 除く）を監視対象に含め、[docker-images-audit.mjs](../../../scripts/docker-images-audit.mjs) の `RECOGNIZER_LAYOUTS` にも `cpu-all` を追加する。
- [x] Go 単体テスト（`config`・`pipeline/client`・`signaling` の各テストと [rtc-mode-layouts.json](../../../sincromisor-server/sincro-rtc/internal/signaling/testdata/rtc-mode-layouts.json)）、Compose テスト（[recognizer-layout-compose.test.mjs](../../../scripts/tests/compose/recognizer-layout-compose.test.mjs)）、および `scripts/tests/unit/docker-images-audit.test.mjs` が `cpu-all` を含めて通過する。
- [x] [examples/compose.env](../../../examples/compose.env) のコメント説明、[compose.md](../../../documents/design/infrastructure/compose.md)、[consul.md](../../../documents/design/infrastructure/consul.md) に `cpu-all` の仕様を同期する。

## 設計判断

- 既存の `current` / `cpu-chat` / `cpu-sincro` の挙動と既定値（`current`）は一切変更しない。
- `sincro-rtc` の GPU 協調処理（[gpu_coordinator_test.go](../../../sincromisor-server/sincro-rtc/internal/signaling/gpu_coordinator_test.go) 等）では、`cpu-all` は GPU 認識器を使用しないため、既存の `cpu-chat` / `cpu-sincro` と同様に GPU 認識器のプリウォーム・退避対象外とする。

## スコープ境界

- **本タスクで扱う範囲**:
    - `sincro-rtc` の認識器レイアウト解析・モード提供・関連テスト
    - `compose/recognizer-layouts/cpu-all.yml`、`Docker/consul/bandog.sh`、`scripts/docker-images-audit.mjs`、Compose / 単体テスト
    - `examples/compose.env`・`compose.md`・`consul.md` の同期
- **今回は行わないこと**:
    - `SINCRO_LLM_ENGINE` の分離（別タスク [task-270102182927-compose-llm-engine-separation](../../infrastructure/task-270102182927-compose-llm-engine-separation/task.md)）
    - `chat-lite` プロファイルと設定例の作成（後続タスク [task-270102182936-chat-lite-profile](../../infrastructure/task-270102182936-chat-lite-profile/task.md)）

## 実装方針

- `sincromisor-server/sincro-rtc/internal/config/recognizer_layout.go`:
    - `ParseRecognizerLayout` に `"cpu-all"` を追加し、`chat` と `sincro` の双方へ `"SpeechRecognizerCPU"` を割り当てる。
- `sincromisor-server/sincro-rtc/internal/signaling/testdata/rtc-mode-layouts.json` および Go テスト群:
    - `cpu-all` の `/config.json` 応答、認識器選択、GPU 協調スキップのケースを追加する。
- `compose/recognizer-layouts/cpu-all.yml`:
    - [cpu-chat.yml](../../../compose/recognizer-layouts/cpu-chat.yml) と同じ構造で定義する。
- `Docker/consul/bandog.sh`:
    - `SINCRO_RECOGNIZER_LAYOUT` の `case` に `cpu-all` を追加して `recognizers="SpeechRecognizerCPU"` とする（`cpu-sincro` のみ `chat_services=""` にする既存条件をそのまま活かす）。
- `scripts/docker-images-audit.mjs` および `scripts/tests/compose/recognizer-layout-compose.test.mjs` / `scripts/tests/integration/bandog-consul.test.mjs`:
    - `cpu-all` を対象レイアウト一覧へ追加する。

## テスト

`sincromisor-server/sincro-rtc` で Go テストを実行する。

```sh
go test ./internal/config/... ./internal/pipeline/client/... ./internal/signaling/...
```

リポジトリルートでインフラ・Compose・構造・Markdown 検査を実行する。

```sh
npm run test:infra
npm run test:infra:compose
npm run check:structure
node_modules/.bin/prettier --check documents/design/infrastructure/compose.md documents/design/infrastructure/consul.md
```

## ドキュメント同期の要否

要。配布設定の選択肢が増えるため、[examples/compose.env](../../../examples/compose.env) のコメント、[compose.md](../../../documents/design/infrastructure/compose.md) の認識器配置表、[consul.md](../../../documents/design/infrastructure/consul.md) の `bandog` 監視記述を更新する。

## 確認結果

- Go の対象 3 パッケージ群で整形・静的検査・テストが通過した。設定と Offer、再接続時の認識器選択、GPU 認識器を操作しないことを確認した。
- インフラ単体 34 件、Compose 26 件、隔離した Consul での `cpu-all` 監視テストが通過した。認識器の登録解除と復旧を検出し、試験コンテナとネットワークを回収した。構造検査と文書整形も通過した。
