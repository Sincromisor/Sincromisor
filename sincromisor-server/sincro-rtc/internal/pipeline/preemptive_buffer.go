package pipeline

import (
	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// handleSpeculativeFailedFrame はTextProcessorからのspeculative_failed制御フレームを処理する。
// 未採用投機の生成失敗だけは世代再初期化せず通常確定経路へフォールバックさせ、採用済みや未知試行は接続異常とする。
func (c *Coordinator) handleSpeculativeFailedFrame(work *generationWork, value protocol.ProcessorResult) bool {
	c.mu.Lock()
	var target *speculativeAttempt
	if work.spec != nil && work.spec.current != nil && work.spec.current.attemptID == value.AttemptID {
		target = work.spec.current
	}
	alreadyAdopted := target != nil && target.adopted
	alreadyCancelled := c.isCancelledLocked(work, value.ResponseMessage.SpeechID, value.AttemptID)
	c.mu.Unlock()

	if alreadyCancelled {
		c.logCancelledDrop(pclient.ServiceProcessor, value.ResponseMessage.SpeechID, value.AttemptID)
		return true
	}
	if target == nil || alreadyAdopted {
		c.runtimeFailure(work, pclient.ServiceProcessor, "speculative_failed", "invalid_data",
			"speech_id", value.ResponseMessage.SpeechID, "attempt_id", value.AttemptID)
		return false
	}
	_ = c.discardSpeculative(work, target, "failed", false)
	return true
}

// bufferSpeculativeResult は未採用投機試行の結果を保留バッファへ積み、採用前出力を防ぐ。
// 保留上限（64件）を超えた場合はfailed扱いで破棄し、attempt_id指定のキャンセルを送る。
func (c *Coordinator) bufferSpeculativeResult(
	work *generationWork,
	value protocol.ProcessorResult,
	final bool,
) (buffered bool) {
	c.mu.Lock()
	if work.spec == nil || work.spec.current == nil || work.spec.current.attemptID != value.AttemptID {
		c.mu.Unlock()
		return false
	}
	cur := work.spec.current
	if cur.adopted {
		c.mu.Unlock()
		return false
	}
	if cur.cancelled || cur.failed {
		c.mu.Unlock()
		return true
	}
	if len(cur.buffered) >= maxSpeculativeBufferedChunks {
		c.mu.Unlock()
		_ = c.discardSpeculative(work, cur, "failed", true)
		return true
	}
	cur.buffered = append(cur.buffered, value)
	if final {
		cur.completed = true
	}
	c.mu.Unlock()
	return true
}

// flushAdoptedSpeculative は採用済み投機試行の保留バッファをprocessorLoop単一ワーカーから順序どおり解放する。
func (c *Coordinator) flushAdoptedSpeculative(work *generationWork, synth SynthesizerClient) bool {
	for {
		c.mu.Lock()
		if work.spec == nil || work.spec.current == nil || !work.spec.current.adopted || work.spec.current.flushed {
			c.mu.Unlock()
			return true
		}
		cur := work.spec.current
		if len(cur.buffered) == 0 {
			cur.flushed = true
			if cur.completed {
				if state := work.known[cur.attemptID]; state != nil {
					state.final = true
					work.finishAttempt(cur.attemptID, state)
				}
				work.spec.current = nil
			}
			c.mu.Unlock()
			return true
		}
		next := cur.buffered[0]
		cur.buffered = cur.buffered[1:]
		isFinal := next.EndOfResponse
		c.mu.Unlock()

		if !c.deliverProcessorResult(work, synth, next, isFinal) {
			return false
		}
	}
}

// deliverProcessorResult は検証済みの通常応答または採用済み投機応答をtext_chとVoiceSynthesizerへ送出する。
func (c *Coordinator) deliverProcessorResult(
	work *generationWork,
	synth SynthesizerClient,
	value protocol.ProcessorResult,
	final bool,
) bool {
	_, accepted, err := c.publishProcessor(work.number, value, final)
	if err != nil {
		c.runtimeFailure(work, pclient.ServiceProcessor, "publish_text", "backpressure_timeout", "speech_id", value.ResponseMessage.SpeechID)
		return false
	}
	if final {
		c.releaseConfirmedLease(work, value.AttemptID, accepted)
		c.mu.Lock()
		if work.spec != nil && work.spec.current != nil && work.spec.current.attemptID == value.AttemptID {
			work.spec.current = nil
		}
		c.mu.Unlock()
	}
	if !accepted || work.ctx.Err() != nil {
		return true
	}
	if c.prepareSynthesis(work, value, final) {
		if err = synth.SendResult(work.ctx, value); err != nil {
			c.runtimeFailure(work, pclient.ServiceSynthesizer, "send_synthesis", "write_failed", "speech_id", value.ResponseMessage.SpeechID)
			return false
		}
		work.synthesisSent++
	}
	return true
}

func (c *Coordinator) isCancelledLocked(work *generationWork, speechID, attemptID int64) bool {
	if c.work != work {
		return false
	}
	if state := work.known[attemptID]; state != nil && state.cancelled && state.speechID == speechID {
		return true
	}
	for _, target := range work.cancelled {
		if target.Matches(speechID, attemptID) {
			return true
		}
	}
	return false
}
