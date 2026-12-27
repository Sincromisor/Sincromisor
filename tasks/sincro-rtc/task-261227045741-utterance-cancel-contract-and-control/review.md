# レビュー: task-261227045741-utterance-cancel-contract-and-control

## 判定

APPROVED

## 理由・申し送り

初回レビューで指摘した 4 点（MessagePack 破壊的契約と `VoiceSynthesizer` の連番・8 枠・`ChunkSequence` 整合、Go/Python 間の所有権・同期境界・失敗時フォールバック・観測点、Mastra Memory / `agent-server` のスコープと合否条件、代表シナリオと双方向契約固定データの具体化）がいずれも `task.md` に一貫して確定されており、現在のコードベース上で安全に実装・検証できる仕様になっている。

実装・評価時の申し送り事項は次の 2 点とする。

- **`output.Processor` におけるキャンセル済み `request_id` 欠番の扱い**: WebSocket 境界の [synthesizer.go](../../../sincromisor-server/sincro-rtc/internal/pipeline/client/synthesizer.go) は `request_id` の厳密連番（`+1`）と `final=true`（`cancelled=true/false`）による 8 枠解放を検証する。一方、`Coordinator` がキャンセル対象チャンクを `c.synthOut` 投入前または滞留除去時に破棄すると、[stream.go](../../../sincromisor-server/sincro-rtc/internal/media/output/stream.go) の `Processor.streamSequence` にはキャンセル済み `request_id` が届かず欠番となる。実装では、`output.Processor` 側のキャンセル後に後続の非キャンセル要求（厳密増加 `RequestID > lastRequestID`、`sequence=0, sample_offset=0`）を正当に受理できるよう `streamSequence` を整合させるか、キャンセル終端を `output.Processor` まで通して状態を進めるかの一貫した設計を採り、欠番で `Session.Close("output_backpressure")` が誤発火しないことを単体試験で確認すること。
- **Python 音声合成の内部ログ整合**: [stream_logging.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/stream_logging.py) の `synthesis_processing` および [VoiceSynthesizer.py](../../../sincromisor-server/voice-synthesizer/src/voice_synthesizer/VoiceSynthesizer/VoiceSynthesizer.py) の `synthesis_operation` は現行実装で `InterruptedError` を `WARNING` / `failed` として記録している。`synthesis_delivery` と合わせて意図的な発話キャンセルを `INFO` / `outcome="cancelled"` へ統一すること。

## 自律補完

- `task.md` の観測点節にある `PacingAbort` 既存理由語彙の例示（`"codec"` / `"reset"` / `"close"`）は、現行コード [vocabulary.go](../../../sincromisor-server/sincro-rtc/internal/observability/vocabulary.go) の `pacingReasons` 実定義（`"lag"` / `"generation"` / `"codec"`）へ読み替え、既存 3 語彙を維持したまま `"cancelled"` を追加する（`AUTO_FIX`）。
