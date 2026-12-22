# sincro-rtcの翻訳ブリッジとセッション生成のエラー分類・関数分割を整理する

## 背景 / 目的

ここ10日間のリアルタイム音声翻訳経路および下流 GPU 協調制御の追加により、`sincro-rtc` の一部ファイルに [コード構造ルール](../../../documents/rules/code-structure.md) および [Goコーディング規約](../../../documents/rules/coding-go.md) 上の課題が残っている。

- `internal/translate/bridge.go` と `internal/rtc/translate.go` でエラー種別の判定に `err.Error()` の文字列比較が使われており、`Bridge.Run` が79コード行、`translateClock` がネスト4段・数値リテラル直書きになっている。
- `internal/rtc/session_build.go` の `newSession` が103コード行・引数12個となり、失敗時の資源解放ブロックが5箇所に重複している。
- `internal/signaling/http_offer.go` の `handleOffer` が77コード行で、入力検証・設定確認・エラー応答変換が単一関数に集中している。
- `internal/signaling/gpu_coordinator.go` の `baseCtx` 構造体フィールドに Go 規約で求められる `// reason:` が欠けている。

公開通信契約と挙動を維持したまま、エラー型の整備・関数分割・資源解放の共通化を行う。

## 完了条件（受け入れ条件）

- [x] `internal/translate` に型付きエラーを導入し、`bridge.go` および `internal/rtc/translate.go` の `err.Error()` 文字列比較によるエラー分岐を `errors.As` / `errors.Is` へ置換する。
- [x] `Bridge.Run` をハンドシェイクと受信ループへ分割し、`translateClock` のイベント適用抽出と定数化を行う。
- [x] `internal/rtc/session_build.go` の `newSession` 引数を構造体へ集約し、失敗時のロールバック解放を重複のない共通解放処理へ整理する。
- [x] `internal/signaling/http_offer.go` のエラー応答変換と初期検証を補助関数へ分離し、`gpu_coordinator.go` の `baseCtx` フィールドに `// reason:` コメントを明記する。
- [x] `sincromisor-server/sincro-rtc` で `gofmt`・`go vet ./...`・`go test -race ./...` がすべて通過する。

## 設計判断

- `internal/signaling/gpu_coordinator.go` と `internal/signaling/offer/registry.go` は凝集度が高くコード行数も基準内のため分割対象に含めない。
- WebRTC シグナリング・DataChannel・`speech-translator` 間の通信プロトコルとエラーコード文字列は変更しない。

## スコープ境界

- 対象: `sincromisor-server/sincro-rtc/internal/translate/bridge.go`（および同パッケージ内エラー定義）、`internal/rtc/translate.go`、`internal/rtc/session_build.go`（と呼び出し元）、`internal/signaling/http_offer.go`、`internal/signaling/gpu_coordinator.go`、および関連単体テスト。
- 対象外: 通信契約変更、Consul ディスカバリの広域統合。

## 実装方針

- `internal/translate/errors.go`（または `bridge.go` 内）に `Error` 型（`Code` / `Err`）とエラーコード定数を定義し、`errors.As` でコードを取り出せるようにする。
- `session_build.go` に `sessionBuildConfig` 相当の内部構造体を導入し、成功時に解除する `cleanup` 変数で `pc`・`encoder`・`decoder`・`audioBridge` の解放を1箇所へ集約する。

## テスト

- `cd sincromisor-server/sincro-rtc && test -z "$(gofmt -l .)"`: PASS
- `cd sincromisor-server/sincro-rtc && go vet ./...`: PASS
- `cd sincromisor-server/sincro-rtc && go test -race ./...`（ホストネットワークが必要な `internal/rtc`・`cmd/sincro-rtc` を含め全パッケージ通過）: PASS
- コメント点検: PASS（`errors.go` の公開型・定数コメント、`gpu_coordinator.go` の `baseCtx` への `// reason:` 付記、ロールバック解放の意図コメントを確認）

## ドキュメント同期の要否

公開通信契約・設定項目を変更しない内部整理のため、設計文書の更新は不要。
