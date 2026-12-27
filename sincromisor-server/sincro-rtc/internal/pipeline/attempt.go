package pipeline

import "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"

// attemptState は生成終了と合成未受信数を同じCoordinatorのmu下で保持する。
// speculative=trueの間は完了済み未採用であってもwork.knownに留め、破棄時のSendCancel伝播を保証する。
type attemptState struct {
	speechID    int64
	final       bool
	pending     int
	cancelled   bool
	speculative bool
}

type attemptIdentity struct{ speechID, attemptID int64 }

// prepareSynthesis は送信より先に合成の枠を計上する。終端受信との競合で未完了数を失わない。
func (c *Coordinator) prepareSynthesis(work *generationWork, value protocol.ProcessorResult, final bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	state := work.known[value.AttemptID]
	if state == nil || state.cancelled {
		return false
	}
	state.final = final
	send := value.VoiceText != nil && *value.VoiceText != ""
	if send {
		state.pending++
	}
	work.finishAttempt(value.AttemptID, state)
	return send
}

func (c *Coordinator) finishSynthesis(work *generationWork, attemptID int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if state := work.known[attemptID]; state != nil {
		state.pending--
		work.finishAttempt(attemptID, state)
	}
}

// finishAttempt は下流が完了した試行を有界の直近履歴へ移す。再生待ちの取消だけに使う。
func (work *generationWork) finishAttempt(attemptID int64, state *attemptState) {
	if !state.final || state.pending != 0 || (state.speculative && !state.cancelled) {
		return
	}
	delete(work.known, attemptID)
	if state.cancelled {
		return
	}
	work.recent = append(work.recent, attemptIdentity{state.speechID, attemptID})
	if len(work.recent) > 64 {
		work.recent = work.recent[1:]
	}
}
