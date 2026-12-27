# Barge-inのin-flight結合テスト追加と投機破棄ログ理由の固定語彙正規化

## 背景 / 目的

[Barge-in制御](../task-261227045747-utterance-barge-in-control/task.md)と[投機的LLM生成](../../performance/task-261227045756-preemptive-llm-generation/task.md)の独立評価において、以下の 2 点が追加作業として推奨された。

1. `Session` の `textOutputLoop` / `synthOutputLoop` と実 `Coordinator` を Pion 非依存で接続し、`NextSynth` で合成チャンクを取り出してから `EnqueueChunk` へ投入するまでの `in-flight` 窓で Barge-in が発火した場合に、割り込み取りこぼし・誤再生・`AckSynth` 漏れが起きないことを自動テストで検証する。
2. `sincromisor-server/sincro-rtc/internal/pipeline/cancel.go` の `DispatchCancel` で直接取消した未採用投機の `preemptive_llm_discarded` ログ理由を、[logging.md](../../../documents/design/infrastructure/logging.md) の固定語彙（`speech_continued` / `text_mismatch` / `failed` / `timeout` / `barge_in` / `reset`）へ正規化し、将来 `client_cancel` 等の理由が渡ってもログ語彙から逸脱しないようにする。

## 完了条件（受け入れ条件）

- [x] `sincromisor-server/sincro-rtc/internal/rtc/barge_in_test.go` に、実 `pipeline.Coordinator` と `Session` の `handleBargeIn`・`textOutputLoop`・`synthOutputLoop`（`handleSynthChunkOutput`）を Pion 非依存で接続した結合テストを追加する。
    - `NextSynth` 取得済み・`EnqueueChunk` 前の `in-flight` 状態（`Final=true` により `work.known` から外れた後、`inFlightSynth` のみが保持する窓）で新規ユーザー発話による Barge-in が発火した際、対象発話が `ActiveResponseSpeechIDs` で捕捉され、`speech_cancelled` 通知と取消登録・`utterance_cancel_requested` 記録が行われ、当該チャンクが `s.output` へ投入されずに破棄され、`AckSynth` により `inFlightSynth` がリークしないことを検証する。
- [x] `sincromisor-server/sincro-rtc/internal/pipeline/cancel.go` の `DispatchCancel` で `preemptive_llm_discarded` を記録する際、`op.control.Reason` を [logging.md](../../../documents/design/infrastructure/logging.md) の固定語彙へ正規化する関数を追加し、`preemptive_test.go` で既知語彙（`barge_in` 等）の保持と未知語彙（`client_cancel` 等）の正規化（`failed`）を検証する。
- [x] Go 静的検査・レース検査・構造検査・Markdown 整形検査がすべて通過する。

## 変更範囲

- `sincromisor-server/sincro-rtc/internal/rtc/barge_in_test.go`
- `sincromisor-server/sincro-rtc/internal/pipeline/cancel.go`
- `sincromisor-server/sincro-rtc/internal/pipeline/preemptive_test.go`

## 確認方法

- `cd sincromisor-server/sincro-rtc && gofmt -l . && go vet ./...`
- `cd sincromisor-server/sincro-rtc && go test -count=1 -race ./internal/pipeline/...`
- `cd sincromisor-server/sincro-rtc && go test -count=1 -race -run TestSessionHandleBargeIn ./internal/rtc/...`
- `npm run tasks:check:structure`
- `npm run check:md`

## ドキュメント同期の要否

不要（既存の `logging.md` 固定語彙契約へ実装を厳格に合わせる防御的修正とテスト追加のみ）。

## 関連

- 依存タスク: [Barge-in制御](../task-261227045747-utterance-barge-in-control/task.md)、[投機的LLM生成](../../performance/task-261227045756-preemptive-llm-generation/task.md)

## 確認結果

- 独立評価: Gemini Neon（`impl-evaluator`）Attempt 2 `PASS`（[eval.md](./eval.md)）
- Go: `gofmt -l .`（差分なし）・`go vet ./...`・`go test -count=1 -race ./internal/pipeline/...`・`go test -count=10 -race -run TestSessionHandleBargeIn ./internal/rtc/...`（Neon 評価側で `-count=20 -race` も確認）— すべて PASS
- 横断検査: `npm run tasks:check:structure`（warnings=0, failures=0）・`npm run check:md`（PASS）・`npm run tasks:check`（PASS）
- コメント点検: PASS（`cancel.go` と追加テストを `documents/rules/source-comments.md` で点検し、独立評価でも適合を確認）
