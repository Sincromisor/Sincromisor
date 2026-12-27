# sincro-rtcの発話取消・投機生成ログのevent属性欠落とConfirmedLease競合を修正する

## 背景 / 目的

2026-12-27 に実装した発話キャンセル・Barge-in・投機的LLM生成の監査で、以下の不具合と観測不整合が見つかった。

1. `sincro-rtc` で追加された新規ログ 7 イベント（計 11 箇所）に明示的な `"event"` 属性がなく、`newJSONLogger` の仕様により本番 VictoriaLogs で `event="log"` に潰れるため、実機検証タスク（`task-261227193715-barge-in-preemptive-real-env-validation`）での集計が機能しない。
2. `sendConfirmedProcessorRequest` が `c.mu` の外で `c.work` / 世代チェックなしに `acquireConfirmedLease` を呼ぶため、`requestReset` / `Close` と競合した際にプロセス共有 `PreemptiveLimiter.confirmedActive` が永久リークし、以後の全セッションで投機生成が `confirmed_active` により永久スキップされ得る。
3. 投機要求の `processor.SendRequest` 失敗時に `attempt.failed` が `false` のまま残り、`preemptive_llm_started` 未出力のまま `preemptive_llm_discarded (reason="reset")` が 1 件余分に計上される。
4. `sincro` モードセッションでも `ConfigurePreemptive` が適用され、`PokeTextProcessorWorker` 実行中にプロセス共有 `confirmedActive` が加算される。

## 完了条件（受け入れ条件）

- [x] 以下の 7 イベント全 11 箇所へ `"event", "<イベント名>"` 属性を追加し、単体テストで JSON ログの `"event"` フィールドを検証する。
    - `utterance_cancel_stale_dropped`（`internal/pipeline/cancel.go`）
    - `utterance_cancel_requested`（`internal/pipeline/cancel.go`）
    - `barge_in_triggered`（`internal/rtc/cancel.go`）
    - `preemptive_llm_skipped`（`internal/pipeline/preemptive.go` 3 箇所）
    - `preemptive_llm_started`（`internal/pipeline/preemptive.go`）
    - `preemptive_llm_adopted`（`internal/pipeline/preemptive.go`）
    - `preemptive_llm_discarded`（`internal/pipeline/preemptive_lifecycle.go` 2 箇所、`internal/pipeline/cancel.go` 1 箇所）
- [x] `sendConfirmedProcessorRequest` の `ConfirmedLease` 取得を `c.mu` 内の `c.work == work && c.runningGenerationLocked(work.number)` 検証下へ統合し、`reset.go` / `coordinator_lifecycle.go` でも `oldWork.wg.Wait()` 完了後にリース解放が保証されるようにする。競合時でも `confirmedActive` が 0 に戻ることを単体テストで確認する。
- [x] 投機要求の `processor.SendRequest` 失敗時に `attempt.failed = true` かつ `work.spec.current = nil` を設定し、未開始試行が `preemptive_llm_discarded` として計上されないようにする。
- [x] `sincro` モード（`talkMode != "chat"`）では `PreemptiveLimiter.confirmedActive` を取得しないようにし、別接続の `chat` セッションの投機生成を阻害しないことを単体テストで確認する。
- [x] 進行中タスク [実機検証タスク](../../performance/task-261227193715-barge-in-preemptive-real-env-validation/task.md) の確認方法へ、`analyze_turn_timeline.py` 流用時に投機複数試行（`outcome == "success"` 優先）および `execution_lane == "primary_preconfirm"` の分離が必要である旨を追記する。

## 変更範囲

- `sincromisor-server/sincro-rtc/internal/pipeline/`（`cancel.go`, `preemptive.go`, `preemptive_lifecycle.go`, `runtime.go`, `reset.go`, `coordinator_lifecycle.go`, 関連テスト）
- `sincromisor-server/sincro-rtc/internal/rtc/`（`cancel.go`, `session_build.go`, 関連テスト）
- `tasks/performance/task-261227193715-barge-in-preemptive-real-env-validation/task.md`
- 今回は行わないこと: `internal/translate/` の修正（別タスクで対応）、完了済みタスク `task-261227045735` の成果物改変。

## 確認方法

- `cd sincromisor-server/sincro-rtc && go test -count=1 ./internal/pipeline/... ./internal/rtc/...`
- `npm run tasks:check:structure`
- `npm run check:md`

## 関連

- 関連タスク: [発話キャンセル機構](../task-261227045741-utterance-cancel-contract-and-control/task.md)、[Barge-in制御](../task-261227045747-utterance-barge-in-control/task.md)、[投機的LLM生成](../../performance/task-261227045756-preemptive-llm-generation/task.md)

## 確認結果

- `go test -count=1 ./internal/pipeline/... ./internal/rtc/...` 通過（ローカルソケット利用を許可した環境で実行）。
- 追加のログ属性回帰テスト、構造検査、Markdown 検査も通過。
- コメント点検: PASS。現世代の確認とリース登録の境界、終了時の回収順序を明記した。
