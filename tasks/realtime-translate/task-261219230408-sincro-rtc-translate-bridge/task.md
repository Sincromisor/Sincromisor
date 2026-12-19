# sincro-rtc に translate モードのセッション経路と音声・テロップ同期出力を実装する

## 背景 / 目的

既存の `sincro-rtc`（Go/Pion）に新規モード `translate` を追加し、4段パイプライン（`pipeline.Coordinator`）を通さずに `SpeechTranslator` 下流サービスと直結できるようにする。既存の `chat` / `sincro` / `echo` / `playback` の挙動と契約を維持しつつ、翻訳音声と翻訳後テロップの順序同期出力、声色見本・翻訳方向の受け渡し、および遅延通知の中継を実現する。

## 完了条件（受け入れ条件）

- [x] **設定・シグナリングの `translate` 対応**:
    - `internal/config/` で `translate` モードの提供可否（Consul の `SpeechTranslator` 有効化・設定フラグ等、T1契約準拠）を扱い、`GET /api/v1/RTCSignalingServer/config.json` の `conversationModes` に提供可能なときだけ `"translate"` を含める。
    - `internal/signaling/` で初回 Offer の `talk_mode: "translate"` および `translate` パラメータ（翻訳方向、声色指定・任意 Base64 見本）を検証し、不正値は HTTP 400、本文 1 MiB 超過は HTTP 413、未提供配置は HTTP 422 で拒否する。更新 Offer（ICE 再起動）では初回設定を維持する。
    - `translate` 有効化有無にかかわらず、既存の `chat` / `sincro` / `echo` / `playback` の受理・拒否条件が変わらないことを確認する。
- [x] **`SpeechTranslator` クライアントと Consul 探索の実装**:
    - `internal/translate/`（新パッケージ）に Consul からの `SpeechTranslator`（`passing=true`）解決と、`/api/v1/SpeechTranslator/translate` 向け MessagePack WebSocket クライアントを実装する。
    - 固定データ（T2で追加したフィクスチャ）で Python 側とのシリアライズ・デシリアライズ互換性を自動検証する。
- [x] **RTC セッション分岐と音声・テロップ順序同期出力**:
    - `internal/rtc/` で `talkMode == "translate"` のセッションは `pipeline.Coordinator` を生成せず、新設する翻訳ブリッジへ 16kHz モノラル PCM 入力を転送する。
    - `internal/media/output/`（または翻訳用出力キュー）で、エンジンから届いた訳音声（48kHz Opus 出力用へリサンプル）と訳文テキストを**単一の順序キュー**へ積み、20ms 送信時計が前の音声フレームをすべて送出した時点で訳文を `text_ch` へ配送する（音声が溜まっている間にテロップだけが先走らないことをテストで証明する）。
    - `ready` / `late` / `done` / `error` の下り通知と、クライアントからの `finish` 送信（グレース期間後に残りをフラッシュして完了）を契約どおり中継し、セッション終了・切断・panic 時にすべての goroutine と WebSocket を確実に回収する。
- [x] **観測性とログ秘匿**:
    - 構造化ログ・Prometheus 指標に `translate` セッションの接続・終了・失敗分類を記録し、訳文・音声・見本データ・SDP をログへ出力しない。

## 設計判断

- **所有権と生存期間**: `translate` セッションの接続資源・goroutine 回収・draining 時の終了期限は既存の `Session` 所有モデル（[session_build.go](../../../sincromisor-server/sincro-rtc/internal/rtc/session_build.go)、[outbound.go](../../../sincromisor-server/sincro-rtc/internal/rtc/outbound.go)）に統一する。
- **4段パイプラインへの非侵襲**: `internal/pipeline/` の `Coordinator` には `translate` 向け分岐を入れない。

## スコープ境界

- 対象
    - `sincromisor-server/sincro-rtc/cmd/sincro-rtc/`
    - `sincromisor-server/sincro-rtc/internal/config/`
    - `sincromisor-server/sincro-rtc/internal/signaling/`
    - `sincromisor-server/sincro-rtc/internal/rtc/`
    - `sincromisor-server/sincro-rtc/internal/media/output/`
    - `sincromisor-server/sincro-rtc/internal/translate/`（新設）
    - [sincro-rtc設計](../../../documents/design/backend/services/sincro-rtc.md)
- 今回行わないこと
    - フロントエンドの変更（別タスク）
    - Docker Compose ファイルの変更（別タスク）
    - `internal/pipeline/` の既存4段パイプライン変更

## 実装方針

- 既存の `echo` / `playback` バイパス経路（[manager_create.go](../../../sincromisor-server/sincro-rtc/internal/rtc/manager_create.go)、[media.go](../../../sincromisor-server/sincro-rtc/internal/rtc/media.go)）に倣い、Session 層で `translate` を分岐する。
- 試験配置方針は [sincro-rtc設計](../../../documents/design/backend/services/sincro-rtc.md#試験配置方針) に従い、模擬 WebSocket サーバーを用いた RTC ペア統合テストで「音声先読み中のテロップ保留」「`finish` 後の残音声送出と `done`」「途中切断の後片付け」を検証する。
- コード規約は [Go規約](../../../documents/rules/coding-go.md) と [コメント品質](../../../documents/rules/source-comments.md) に従う。

## テスト

- `sincromisor-server/sincro-rtc/` で以下を実行しすべて通過した。
    - `gofmt -l ./cmd ./internal`（差分なし）
    - `go vet ./...`（通過）
    - `go build ./cmd/sincro-rtc`（通過）
    - `go test -race ./internal/config/... ./internal/signaling/... ./internal/translate/... ./internal/media/output/... ./internal/rtc/...`（全パッケージ・Pion ペア統合テスト通過）
    - `node_modules/.bin/prettier --check documents/design/backend/services/sincro-rtc.md`（通過）
- コメント点検: PASS

## ドキュメント同期の要否

要（[sincro-rtc設計](../../../documents/design/backend/services/sincro-rtc.md) に `translate` 経路・追加パッケージ `internal/translate`・起動引数を同期する）。

## 関連

- 先行タスク: [speech-translator サービスの骨格・WebSocket契約・疑似エンジンを実装する](../task-261219230358-translator-service-skeleton/task.md)
- 後続タスク: [speech-translator の Dockerfile・Compose translate プロファイルとモデル配置手順を整備する](../task-261219230434-compose-translate-profile/task.md)
