# 接続再初期化なしで発話単位の生成・合成・再生を中断できるキャンセル機構を導入する

## 背景 / 目的

現状の音声パイプライン（[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)）では、進行中の LLM 応答生成・TTS 合成・Go 再生キューを途中で止める手段が「WebSocket 4 接続の切断と世代再初期化」しか存在しない。そのため、以下の 2 つの重要な改善が実現できない。

1. 応答中にユーザーが話し始めたときの安全な割り込み停止（Barge-in）。
2. ターン確定前に LLM を先行実行し、ユーザーが話し続けたら破棄する投機的生成（Preemptive Generation）。

また、GPU 資源が限られる環境では、不要になった LLM 応答や TTS 合成を放置すると `llama-server` の生成スロットや VRAM・CPU 合成キューを占有し続け、次の発話が詰まったりタイムアウトで切断されたりする原因になる。本タスクでは、WebSocket 接続を維持したまま発話／試行単位で下流処理と再生キューを安全に中断・回収できる契約と制御基盤を導入する。

## 確定仕様（契約・所有権・同期境界・観測点）

### 1. 識別子と MessagePack 破壊的契約

本タスクは音声パイプライン WebSocket / MessagePack の破壊的契約変更を含み、`sincro-models`、`sincro-rtc`、`text-processor`、`voice-synthesizer` および互換性固定データを同一タスクで同期更新する。

- **識別子分担**:
    - `speech_id`（既存、`int64 >= 0`）: 発話単位の識別子。同一発話に紐づく複数 TTS 要求・応答を一括識別する（Barge-in 向け）。
    - `attempt_id`（新規・必須、`int64 >= 1`）: Go 調停器（`Coordinator`）が世代内で `1` から単調増加採番する生成試行 ID。通常確定発話でも要求ごとに採番し、後続の投機的 LLM 生成では同一 `speech_id` 内の試行を区別できる。
- **既存モデルへの必須フィールド追加（`TextProcessorResult.Raw` 無改変転送の維持）**:
    - `TextProcessorRequest` と `TextProcessorResult` に必須フィールド `attempt_id: int64`（`>= 1`）を追加する。`TextProcessorResult.from_request()` が `attempt_id` をそのまま引き継ぐため、Go は `TextProcessorResult.Raw` を再符号化せず `VoiceSynthesizer` へ転送する既存契約を維持する。
    - `VoiceSynthesizerChunk` に必須フィールド `attempt_id: int64`（`>= 1`）と `cancelled: bool` を追加する。
- **キャンセル制御フレーム（`PipelineCancelControl`）とメッセージ判別**:
    - 同一 WebSocket（`/api/v1/TextProcessor/{talk_mode}` および `/api/v1/VoiceSynthesizer/synthesize`）上で、通常要求（`control` キーなし）とキャンセル制御フレーム（トップレベルに `control: "cancel"` キーを持つ）を厳格に判別する。未知の `control` 値・型不正・`session_id` 不一致は接続異常（既存エラー処理）とする。
    - `PipelineCancelControl` の必須スキーマ:
        - `control: "cancel"`（固定文字列）
        - `session_id: string`（非空、接続の `session_id` と一致）
        - `speech_id: int64`（`>= 0`）
        - `attempt_id: int64 | nil`（`nil` の場合は当該 `speech_id` の全試行を一括キャンセル、非 `nil`（`>= 1`）の場合は当該 `speech_id` かつ `attempt_id` の試行のみキャンセル）
        - `reason: string`（固定語彙: `"barge_in"` / `"superseded"` / `"client_cancel"`）
- **`VoiceSynthesizer` の連番・8 枠・`ChunkSequence` 契約**:
    - Python `VoiceSynthesizerWorker` は受理した全合成要求（`request_id = 1, 2, ...`）に対し、必ず 1 回の終端チャンク（`final=true`）を `request_id` 昇順で返す。
    - 正常終端は `final=true, cancelled=false, sequence >= 1, pcm=b"", message="", mora_queue=[]` を維持する。
    - 途中中断またはキュー待機中スキップ時はキャンセル終端チャンク `final=true, cancelled=true, pcm=b"", message="", mora_queue=[]` を返す（待機中スキップ時は `sequence=0, sample_offset=0`、送出途中中断時は次の `sequence` と送出済み `sample_offset`）。
    - Go の `client/synthesizer.go`（8 枠管理 `synthesisRequests`）、`protocol/synth_chunk.go`（`ChunkSequence.Accept`）、`output/stream.go`（`Processor.EnqueueChunk`）は `final=true, cancelled=true` を正当な終端として受理し、8 枠の解放・`request_id` 連番の進行・再生項目の即時破棄（モーラ全体整合検証のスキップ）を行う。

### 2. 所有権・同期境界・失敗時フォールバック

- **Go 側の調停境界（`rtc.Session` / `Coordinator` / `output.Processor` / `datachannel.Dispatcher`）**:
    - 三者を所有する `rtc.Session` に単一の調停入口 `CancelUtterance(speechID int64, attemptID *int64, reason string) error` を設ける。
    - `Coordinator.CancelUtterance(speechID int64, attemptID *int64, reason string) error` は、`outputMu` / `mu` 境界下でキャンセル対象を世代内有界集合（上限 64 件の FIFO、世代再初期化・終了時に全クリア）へ登録し、滞留中の `textOut` / `synthOut` から対象要素だけを選択除去したうえで、`TextProcessor` と `VoiceSynthesizer` へ `PipelineCancelControl` を送信する。未完了 `requests` の対象要求と遅着した対象応答・合成チャンクはエラー（世代再初期化）にせず破棄し、確定済みチャット履歴（`Coordinator.history`）へ混入させない。
    - `Session.CancelUtterance` は `s.outboundMu` バリア下で `output.Processor.CancelUtterance(speechID, attemptID)` と `datachannel.Dispatcher.CancelSpeech(speechID)` を適用する。`datachannel.Dispatcher` は `telopQueue`（および必要に応じ未確定応答の `textQueue`）に発話識別子を保持し、指定 `speechID` の未送信項目だけを選択破棄して `QueueDepthDelta` を釣り合わせる（後続発話や確定済みユーザー表示を消さない）。
    - `Session.handleSynthChunkOutput`（`ErrSpeechQueueFull` の 20ms 再試行ループ）は、キャンセル済み対象のチャンクであれば即スキップし、非キャンセル対象でもキャンセルで空いたキューへ直ちに復帰する。初回 RTP 送信前に破棄された要求では `outbound_first_audio_sent` を出力しない。
- **Python 側の接続維持キャンセル・同期 I/O・keepalive**:
    - `TextProcessorWorker`: 受信タスクが `PipelineCancelControl` を受理したら、一致する実行中応答タスクだけを内部キャンセルして接続（`communicate()`）を維持する。`aclosing(self.process_async(...))` により `MastraClient` の HTTP/SSE 応答を即座に閉じ、待機キュー内の対象要求も破棄する。親タスク取消・WebSocket 切断・不正フレームは従来どおり接続終了とする。
    - `VoiceSynthesizerWorker`: 受信タスクと直列合成タスクを分離し、未処理キューに有界上限（16 件、超過は接続異常）とキャンセル済みターゲットの有界集合（上限 64 件）を持つ。受信タスクが常時受信するため `BackpressureWebSocketProtocol` による受信停止誤発火を防ぎつつ、進行中要求が一致すれば `StreamContext.cancelled.set()` を立てる。停止保証範囲は、`audio_query` / 合成開始前の事前検査（待機中スキップ時は VOICEVOX HTTP 未発行で即 `sequence=0, final=true, cancelled=true` 返送）および `VoiceVox.query_synthesis_stream` の `iter_content(chunk_size=9600)` チャンク境界での `InterruptedError` による HTTP 応答クローズとする。中断時は Redis / S3 キャッシュへ保存せず、`previous_speech_id`（先頭 100ms 無音判定）は先頭データチャンク（`sequence=0, final=false`）を送出した発話だけで更新する。
- **失敗時フォールバックと冪等性**:
    - キャンセル制御フレームの送信失敗（`write_failed`）やキャンセル対象外の不正データ・契約違反は、既存の `Coordinator.requestReset`（世代再初期化）へフォールバックする。
    - 既完了・未知の `speech_id` / `attempt_id` に対するキャンセルは冪等な無操作とする。

### 3. 観測点（構造化ログ・メトリクス）

本文・音声をログへ含めない前提で以下を定義し、[logging.md](../../../documents/design/infrastructure/logging.md) へ同期する。

- Go `Coordinator`: `utterance_cancel_requested`（`session_id`, `generation`, `speech_id`, `attempt_id`, `reason`）およびキャンセル遅着破棄 `utterance_cancel_stale_dropped`（`session_id`, `service`, `speech_id`, `attempt_id`, `count`）。
- `pipeline_interrupted`: キャンセル終端チャンク（`final=true, cancelled=true`）も 1 要求の完了受信として `synthesis_received` に計上し、未受信（`synthesis_unreceived`）へ誤計上しない。
- Go `observability`: `PacingAbort` の固定理由語彙へ `"cancelled"` を追加し、発話キャンセルによる再生破棄を `"codec"` / `"reset"` / `"close"` と区別する。
- Python `TextProcessorWorker` / `VoiceSynthesizerWorker`: 発話キャンセル時はそれぞれ `conversation_processing` / `synthesis_delivery` を `INFO` レベル・`outcome="cancelled"` で記録し、`WARNING` / `failed` 扱いしない。

### 4. Mastra Memory（`agent-server`）の履歴保護境界

- 本タスクでは `sincromisor-server/agent-server/src/mastra/__tests__/streamDisconnect.test.ts` を拡張し、同一 thread（`sincromisor:${session_id}`）に対する実 HTTP/SSE 切断後に、同じ thread の Mastra Memory へ中断時の途中応答・不完全履歴が残らないかを本番用アダプター（`createNodeServer(mastra)`）で検証する。
- 中断履歴が同一 thread へ残存する挙動が確認された場合は、記録だけで完了とせず、本タスク内で `agent-server` の履歴保護対応（および [agent-server.md](../../../documents/design/backend/services/agent-server.md) の同期）まで実施する。

## 完了条件（受け入れ条件）

- [x] `speech_id`・`attempt_id`・`PipelineCancelControl`・`VoiceSynthesizerChunk.cancelled` の契約を `sincro-models`・`sincro-rtc`・`text-processor`・`voice-synthesizer` で一貫して定義・実装し、双方向の契約固定データ（`generate_fixtures.py --check` および `generate_go_payloads.go` + `test_go_pipeline_protocol_compat.py`）が一致する。
- [x] `sincro-rtc`（`rtc.Session` / `internal/pipeline` / `internal/media/output` / `internal/rtc/datachannel`）で発話／試行をキャンセルしたとき、以下を満たす。
    - 未送信の TTS 要求、受信途中の合成チャンク検証状態、再生キュー内の対象発話 PCM、および `Dispatcher` 内の対象発話の未送信テロップを選択破棄し、後続発話の表示・再生を壊さないこと。
    - キャンセル後に遅着した旧試行のテキスト・合成チャンク・キャンセル終端通知を世代再初期化せず安全に破棄・枠解放できること。
    - 確定済みチャット履歴（`Coordinator.history`）に未完了・キャンセル済みの応答を混入させないこと。
    - 初回 RTP 送信前に破棄された要求では `outbound_first_audio_sent` を出力しないこと。
    - キャンセル送信失敗時は既存の世代再初期化へフォールバックし、既完了・未知 ID のキャンセルは冪等に無視すること。
- [x] `TextProcessor` が `PipelineCancelControl` を受理したとき、接続を維持したまま進行中の `MastraClient` HTTP/SSE ストリームを即座に中止（`aclosing` / HTTP 切断）して生成スロットを解放し、キャンセルされた応答を確定履歴へ追加せず、後続要求を継続できること。
- [x] `VoiceSynthesizer` が `PipelineCancelControl` を受理したとき、接続を維持したまま進行中合成のチャンク境界停止または待機中スキップを行い、必ず `final=true, cancelled=true` 終端チャンクを返送し、不完全な音声をキャッシュ（Redis / S3）へ保存せず、次要求を正常に処理できること。
- [x] 本番用アダプター接続試験および自動テストで、以下の代表シナリオをすべて通過すること。
    - 生成中キャンセル（実 HTTP/SSE 切断＋同一 `sincromisor:${session_id}` thread の Mastra Memory 履歴非汚染確認を含む）
    - 合成中キャンセル（キャッシュ非保存・次要求継続）
    - 待機中（先頭チャンク未送出）キャンセル（VOICEVOX HTTP 未発行・`sequence=0, final=true, cancelled=true`・`previous_speech_id` 非更新）
    - 先読み 300ms 待機中（`ErrSpeechQueueFull` 再試行中）キャンセル
    - 8 枠到達時のキャンセルによる枠解放と 9 件目要求の完了
    - 短時間の連続キャンセル後の通常発話応答継続（孤立タスク・ゴルーチン・リーク・デッドロックなし）
- [x] 破壊的変更の影響を含め、[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)、[sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[text-processor.md](../../../documents/design/backend/services/text-processor.md)、[voice-synthesizer.md](../../../documents/design/backend/services/voice-synthesizer.md)、[logging.md](../../../documents/design/infrastructure/logging.md)（および `agent-server` 変更時は [agent-server.md](../../../documents/design/backend/services/agent-server.md)）を同期する。

## 設計判断

- 本タスクは高リスク変更（WebSocket / MessagePack の公開内部契約および複数リソース所有者の状態機械）に該当するため、専用ワークツリーと独立レビュー（`task-reviewer`）・独立評価（`impl-evaluator`）を適用する。
- 契約（[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)）の原則に従い、`sincro-models`・Go 調停器・Python 下流サービスを同一タスク内で同期更新する。
- キャンセル機構の「基盤」と、いつキャンセルを発火するか（Barge-in 発火条件、投機的生成トリガー）を分離する。本タスクでは発火ポリシーを入れず、既定の通常会話動作を維持したままキャンセル API・状態遷移・資源回収の正当性を確立する。

## スコープ境界

- 対象: `sincro-models`、`sincro-rtc`（`internal/pipeline`、`internal/media/output`、`internal/rtc`、`internal/rtc/datachannel`、`internal/observability`）、`text-processor`、`voice-synthesizer`、`agent-server`（同一 thread の中断履歴検証および必要時の保護対応）、契約固定データ、単体・本番用アダプター接続テスト、設計文書同期。
- 今回行わないこと: ユーザー発話再開による自動 Barge-in 発火（[後続タスク](../task-261227045747-utterance-barge-in-control/task.md)）、投機的 LLM 生成（[後続タスク](../../performance/task-261227045756-preemptive-llm-generation/task.md)）、フロントエンドの DataChannel 契約変更（既存 `text_ch` / `telop_ch` を維持）。

## 確認結果

- 実装ブランチ・コミット: `codex/task-261227045741-utterance-cancel-contract-and-control`（`820b4e379`）
- 仕様レビュー: [review.md](review.md)（`APPROVED`）
- 独立評価: [eval.md](eval.md)（`PASS`、試行 2 回）
- 契約固定データ双方向検証: `generate_fixtures.py --check` および `generate_go_payloads.go` + `test_go_pipeline_protocol_compat.py` 通過。
- Go: `gofmt -l .`、`go vet ./...`、`go test -count=1 -race ./internal/pipeline/... ./internal/media/output/... ./internal/rtc/... ./internal/observability/...`（Pion ローカルピア接続テストを含む全 9 パッケージ）通過。
- Python: `ruff check`、`ruff format --check`、`ty check`、`pytest`（`sincro-models`・`text-processor`・`voice-synthesizer`、308 passed, 1 skipped）通過。
- AgentServer 本番用アダプター接続試験: `npm test`（13/13 passed。同一 `sincromisor:${session_id}` thread の HTTP/SSE 切断で中断履歴が Mastra Memory へ混入する挙動を再現し、`streamMemory.ts` で正常終端まで保存保留する保護を実装・検証済み）。
- 構造・ゲート・コミット・リンク: `npm run tasks:check:structure -- --base 48a42bd4d`、`npm run gate`（lint / check:md / build / frontend 1,083 tests）、`npm run commit:check`、`npm run tasks:fixlinks -- --check` 通過。
- コメント点検: PASS。

## テスト

- 契約互換性:
    - `generate_fixtures.py --check`（Python → Go 固定データ一致）
    - `generate_go_payloads.go` + `uv run --group dev pytest sincromisor-server/sincro-models/tests/test_go_pipeline_protocol_compat.py`（Go → Python 双方向一致）
- 単体・結合テスト:
    - Go: `go test -race ./internal/pipeline/... ./internal/media/output/... ./internal/rtc/... ./internal/observability/...`
    - Python: `sincro-models`、`text-processor`、`voice-synthesizer` の `ruff check`、`ruff format --check`、`ty check`、`pytest`
    - AgentServer 本番用アダプター接続試験: `streamDisconnect.test.ts`（同一 `sincromisor:${session_id}` thread の切断後履歴非汚染・次発話応答継続を含む）
- 構造検査・全体ゲート:
    - `npm run tasks:check:structure` および `npm run gate`（高リスク変更のため）

## ドキュメント同期の要否

要。音声パイプラインの WebSocket / MessagePack 契約に破壊的変更が入るため、[audio-pipeline-websocket.md](../../../documents/design/contracts/audio-pipeline-websocket.md)、[sincro-rtc.md](../../../documents/design/backend/services/sincro-rtc.md)、[text-processor.md](../../../documents/design/backend/services/text-processor.md)、[voice-synthesizer.md](../../../documents/design/backend/services/voice-synthesizer.md)、[logging.md](../../../documents/design/infrastructure/logging.md)（および `agent-server` 変更時は [agent-server.md](../../../documents/design/backend/services/agent-server.md)）を同期する。

## 関連

- 依存タスク: [1ターン実測タイムライン分析](../../performance/task-261227045735-voice-pipeline-critical-path-analysis/task.md)
- 後続タスク: [Barge-in制御導入](../task-261227045747-utterance-barge-in-control/task.md)、[投機的LLM生成導入](../../performance/task-261227045756-preemptive-llm-generation/task.md)
