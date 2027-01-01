package pipeline

import "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"

// discardEmptyRecognition は確定結果の照合と字幕更新後に呼び、同じ発話の投機試行だけを破棄する。
// 先行する有効な発話の応答は継続できるよう、発話全体の取消は行わない。
func (c *Coordinator) discardEmptyRecognition(work *generationWork, value protocol.RecognizerResult) error {
	c.mu.Lock()
	var target *speculativeAttempt
	if work.spec != nil {
		if work.spec.candidate.speechID == value.SpeechID {
			work.spec.candidate = speculativeCandidate{}
		}
		if cur := work.spec.current; cur != nil && cur.speechID == value.SpeechID {
			target = cur
		}
	}
	c.mu.Unlock()
	c.logger.Info("Discarded empty recognition", "event", "recognition_discarded",
		"session_id", value.SessionID, "speech_id", value.SpeechID, "sequence_id", value.SequenceID,
		"generation", work.number, "reason", "empty_transcript")
	return c.discardSpeculative(work, target, "text_mismatch", true)
}
