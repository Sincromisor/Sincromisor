package pipeline

import (
	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// IsCancelled は現世代内の取消対象を照合する。
func (c *Coordinator) IsCancelled(generation uint64, speechID, attemptID int64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.work == nil || c.work.number != generation {
		return false
	}
	if state := c.work.known[attemptID]; state != nil && state.cancelled && state.speechID == speechID {
		return true
	}
	for _, target := range c.work.cancelled {
		if target.Matches(speechID, attemptID) {
			return true
		}
	}
	return false
}

func (c *Coordinator) logCancelledDrop(service pclient.Service, speechID, attemptID int64) {
	c.logger.Info("utterance_cancel_stale_dropped", "event", "utterance_cancel_stale_dropped", "session_id", c.sessionID, "service", service, "speech_id", speechID, "attempt_id", attemptID, "count", 1)
}

// CancelOperation はロック下で確定した取消対象と下流送信先を保持する。
// Session側がoutboundMuを解放した後にDispatchCancelでネットワークI/Oを実行するために分離する。
type CancelOperation struct {
	work                *generationWork
	set                 ClientSet
	control             protocol.PipelineCancelControl
	active              bool
	discardedSpecSpeech int64
	discardedSpecID     int64
}

// CancelUtterance は出力の公開と直列化して対象を登録し、下流の枠待ちと独立して取消制御を送信する。
func (c *Coordinator) CancelUtterance(speechID int64, attemptID *int64, reason string) error {
	op, err := c.RegisterCancel(speechID, attemptID, reason)
	if err != nil || op == nil {
		return err
	}
	return c.DispatchCancel(op)
}

// RegisterCancel は対象の照合、要求解放、出力の選択除去を出力ロック下で確定する。ネットワークI/Oは行わない。
func (c *Coordinator) RegisterCancel(speechID int64, attemptID *int64, reason string) (*CancelOperation, error) {
	c.outputMu.Lock()
	defer c.outputMu.Unlock()
	c.mu.Lock()
	work, set := c.work, c.set
	if work == nil || set == nil || !c.runningGenerationLocked(work.number) {
		c.mu.Unlock()
		return nil, nil
	}
	control := protocol.PipelineCancelControl{Control: "cancel", SessionID: c.sessionID, SpeechID: speechID, AttemptID: attemptID, Reason: reason}
	if _, err := protocol.EncodePipelineCancelControl(control); err != nil {
		c.mu.Unlock()
		return nil, err
	}
	if attemptID != nil {
		value := *attemptID
		control.AttemptID = &value
	}
	active, known := work.cancelMatch(control)
	if !known || work.alreadyCancelled(control) {
		c.mu.Unlock()
		return nil, nil
	}
	discardedSpeechID, discardedAttemptID := work.recordCancel(control)
	c.mu.Unlock()
	filterOutput(c.textOut, func(value Output[protocol.ChatMessage]) bool {
		return !value.Confirmed && value.Value.MessageType != "user" && control.Matches(value.Value.SpeechID, value.AttemptID)
	})
	filterOutput(c.synthOut, func(value Output[protocol.SynthesizerChunk]) bool {
		return control.Matches(value.Value.SpeechID, value.Value.AttemptID)
	})
	return &CancelOperation{
		work:                work,
		set:                 set,
		control:             control,
		active:              active,
		discardedSpecSpeech: discardedSpeechID,
		discardedSpecID:     discardedAttemptID,
	}, nil
}

// normalizePreemptiveDiscardReason は直接取消の理由をlogging.mdの固定語彙へ正規化する。
// 既知の6語彙以外はすべて"failed"へ丸め、将来client_cancel等の直接取消経路が増えてもログ契約を逸脱させない。
func normalizePreemptiveDiscardReason(reason string) string {
	switch reason {
	case "speech_continued", "text_mismatch", "failed", "timeout", "barge_in", "reset":
		return reason
	default:
		return "failed"
	}
}

// DispatchCancel はRegisterCancelで確定した取消制御をロック外で下流サービスへ送信する。
func (c *Coordinator) DispatchCancel(op *CancelOperation) error {
	if op == nil {
		return nil
	}
	if op.discardedSpecID > 0 {
		count := c.preemptiveDiscarded.Add(1)
		c.logger.Info("preemptive_llm_discarded", "event", "preemptive_llm_discarded",
			"session_id", op.control.SessionID, "generation", op.work.number,
			"speech_id", op.discardedSpecSpeech, "attempt_id", op.discardedSpecID,
			"reason", normalizePreemptiveDiscardReason(op.control.Reason), "count", count)
	}
	c.logger.Info("utterance_cancel_requested", "event", "utterance_cancel_requested", "session_id", op.control.SessionID, "generation", op.work.number, "speech_id", op.control.SpeechID, "attempt_id", op.control.AttemptID, "reason", op.control.Reason)
	if !op.active {
		return nil
	}
	if err := op.set.Processor().SendCancel(op.work.ctx, op.control); err != nil {
		c.runtimeFailure(op.work, pclient.ServiceProcessor, "send_cancel", "write_failed")
		return err
	}
	if err := op.set.Synthesizer().SendCancel(op.work.ctx, op.control); err != nil {
		c.runtimeFailure(op.work, pclient.ServiceSynthesizer, "send_cancel", "write_failed")
		return err
	}
	return nil
}

// cancelMatch は未完了試行と再生待ちになり得る直近完了試行を区別する。
func (work *generationWork) cancelMatch(control protocol.PipelineCancelControl) (active, known bool) {
	for attempt, state := range work.known {
		if !state.cancelled && control.Matches(state.speechID, attempt) {
			return true, true
		}
	}
	for _, entry := range work.recent {
		if control.Matches(entry.speechID, entry.attemptID) {
			return false, true
		}
	}
	return false, false
}

func (work *generationWork) alreadyCancelled(control protocol.PipelineCancelControl) bool {
	for _, target := range work.cancelled {
		if target.SpeechID == control.SpeechID && (target.AttemptID == nil || (control.AttemptID != nil && target.Matches(control.SpeechID, *control.AttemptID))) {
			return true
		}
	}
	return false
}

// recordCancel は世代内の直近64件を保持し、応答の照合表から対象要求を解放する。呼出元がmuを保持する。
// 未採用の投機試行を直接取り消した場合は、ロック外で破棄ログを記録できるよう対象IDを返す。
func (work *generationWork) recordCancel(control protocol.PipelineCancelControl) (discardedSpeechID, discardedAttemptID int64) {
	work.cancelled = append(work.cancelled, control)
	if len(work.cancelled) > 64 {
		work.cancelled = work.cancelled[1:]
	}
	for attempt, state := range work.known {
		if control.Matches(state.speechID, attempt) {
			state.speculative = false
			state.cancelled = true
			state.final = true
			work.finishAttempt(attempt, state)
		}
	}
	if work.spec != nil {
		if cur := work.spec.current; cur != nil && control.Matches(cur.speechID, cur.attemptID) {
			if !cur.adopted && !cur.cancelled && !cur.failed {
				cur.cancelled = true
				cur.buffered = nil
				cur.lease.ReleaseDiscarded(false)
				discardedSpeechID = cur.speechID
				discardedAttemptID = cur.attemptID
			}
			work.spec.current = nil
		}
		for attempt, entry := range work.spec.confirmedLeases {
			if control.Matches(entry.speechID, attempt) {
				entry.lease.Release(false)
				delete(work.spec.confirmedLeases, attempt)
			}
		}
	}
	work.conv.mu.Lock()
	defer work.conv.mu.Unlock()
	for key, request := range work.conv.requests {
		if control.Matches(request.RequestMessage.SpeechID, request.AttemptID) {
			delete(work.conv.requests, key)
		}
	}
	return discardedSpeechID, discardedAttemptID
}

// filterOutput は出力ロック下で対象を除き、他の項目のFIFO順序を保つ。
func filterOutput[T any](queue chan Output[T], matches func(Output[T]) bool) {
	kept := make([]Output[T], 0, len(queue))
	for i := len(queue); i > 0; i-- {
		select {
		case value := <-queue:
			if !matches(value) {
				kept = append(kept, value)
			}
		default:
		}
	}
	for _, value := range kept {
		queue <- value
	}
}

func (c *Coordinator) publishProcessor(generation uint64, value protocol.ProcessorResult, final bool) ([]protocol.ChatMessage, bool, error) {
	c.outputMu.Lock()
	defer c.outputMu.Unlock()
	if c.IsCancelled(generation, value.ResponseMessage.SpeechID, value.AttemptID) {
		c.logCancelledDrop(pclient.ServiceProcessor, value.ResponseMessage.SpeechID, value.AttemptID)
		return nil, false, nil
	}
	accepted, err := enqueueOutputLocked(c, pclient.ServiceProcessor, c.textOut, Output[protocol.ChatMessage]{Generation: generation, AttemptID: value.AttemptID, Confirmed: final, Value: value.ResponseMessage})
	if accepted && final {
		c.mu.Lock()
		c.history = append(c.history, value.ResponseMessage)
		c.mu.Unlock()
	}
	return nil, accepted, err
}
