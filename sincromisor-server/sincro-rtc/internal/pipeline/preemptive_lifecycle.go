package pipeline

import "time"

func (work *generationWork) signalPauseCancel() {
	if work.pauseCancel == nil {
		return
	}
	select {
	case work.pauseCancel <- struct{}{}:
	default:
	}
}

func (work *generationWork) signalAdopt() {
	if work.adoptReady == nil {
		return
	}
	select {
	case work.adoptReady <- struct{}{}:
	default:
	}
}

// discardSpeculative は未採用の投機試行をattempt_id指定で破棄し、リース解放とログ記録を1回だけ行う。
func (c *Coordinator) discardSpeculative(
	work *generationWork,
	target *speculativeAttempt,
	reason string,
	sendCancel bool,
) error {
	if target == nil {
		return nil
	}
	c.mu.Lock()
	if target.adopted || target.cancelled || target.failed {
		c.mu.Unlock()
		return nil
	}
	if reason == "failed" {
		target.failed = true
	} else {
		target.cancelled = true
	}
	target.buffered = nil
	if work.spec != nil && work.spec.current == target {
		work.spec.current = nil
	}
	lease := target.lease
	speechID, attemptID := target.speechID, target.attemptID
	c.mu.Unlock()

	countAsFailure := reason == "speech_continued" || reason == "text_mismatch" || reason == "failed" || reason == "timeout"
	lease.ReleaseDiscarded(countAsFailure)
	discardedCount := c.preemptiveDiscarded.Add(1)
	c.logger.Info("preemptive_llm_discarded", "event", "preemptive_llm_discarded",
		"session_id", c.sessionID, "generation", work.number,
		"speech_id", speechID, "attempt_id", attemptID,
		"reason", reason, "count", discardedCount)
	if !sendCancel {
		c.cleanupFailedSpeculativeRequest(work, attemptID)
		return nil
	}
	id := attemptID
	return c.CancelUtterance(speechID, &id, "superseded")
}

func (c *Coordinator) cleanupFailedSpeculativeRequest(work *generationWork, attemptID int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if state := work.known[attemptID]; state != nil {
		state.speculative = false
		state.cancelled = true
		state.final = true
		work.finishAttempt(attemptID, state)
	}
	work.conv.mu.Lock()
	for key, req := range work.conv.requests {
		if req.AttemptID == attemptID {
			delete(work.conv.requests, key)
		}
	}
	work.conv.mu.Unlock()
}

// acquireConfirmedLeaseLocked は現世代を確認した呼出元がmuを保持して実行する。
func (c *Coordinator) acquireConfirmedLeaseLocked(work *generationWork, speechID, attemptID int64) {
	limiter := c.preemptive.Limiter
	if c.talkMode != "chat" || limiter == nil || work.spec == nil {
		return
	}
	lease := limiter.AcquireConfirmed()
	work.spec.confirmedLeases[attemptID] = confirmedLeaseEntry{speechID: speechID, lease: lease}
}

func (c *Coordinator) releaseConfirmedLease(work *generationWork, attemptID int64, succeeded bool) {
	c.mu.Lock()
	if work == nil || work.spec == nil {
		c.mu.Unlock()
		return
	}
	entry := work.spec.confirmedLeases[attemptID]
	delete(work.spec.confirmedLeases, attemptID)
	c.mu.Unlock()
	entry.lease.Release(succeeded)
}

// releaseAllSpeculativeLeases は世代再初期化またはClose時に保持中の全リースを漏れなく解放する。
func (c *Coordinator) releaseAllSpeculativeLeases(work *generationWork, reason string) {
	if work == nil || work.spec == nil {
		return
	}
	c.mu.Lock()
	cur := work.spec.current
	work.spec.current = nil
	var curLease *SpeculativeLease
	var logDiscard bool
	var speechID, attemptID int64
	if cur != nil && !cur.adopted && !cur.cancelled && !cur.failed {
		cur.cancelled = true
		cur.buffered = nil
		curLease = cur.lease
		speechID, attemptID = cur.speechID, cur.attemptID
		logDiscard = true
	}
	leases := make([]*ConfirmedLease, 0, len(work.spec.confirmedLeases))
	for id, entry := range work.spec.confirmedLeases {
		leases = append(leases, entry.lease)
		delete(work.spec.confirmedLeases, id)
	}
	c.mu.Unlock()
	if curLease != nil {
		curLease.ReleaseDiscarded(false)
	}
	if logDiscard {
		count := c.preemptiveDiscarded.Add(1)
		c.logger.Info("preemptive_llm_discarded", "event", "preemptive_llm_discarded",
			"session_id", c.sessionID, "generation", work.number,
			"speech_id", speechID, "attempt_id", attemptID,
			"reason", reason, "count", count)
	}
	for _, lease := range leases {
		lease.Release(false)
	}
}

func resetTimer(timer **time.Timer, ch *<-chan time.Time, d time.Duration) {
	if *timer == nil {
		*timer = time.NewTimer(d)
		*ch = (*timer).C
		return
	}
	stopTimer(*timer, ch)
	(*timer).Reset(d)
	*ch = (*timer).C
}

func stopTimer(timer *time.Timer, ch *<-chan time.Time) {
	if timer == nil {
		return
	}
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}
	*ch = nil
}

// handleSafetyTimeout は安全タイムアウト満了時に未採用の投機試行を破棄する。
// 応答生成が完了済みでも確定認識が未到着ならプロセス共有スロットを滞留させないため破棄する。
func (c *Coordinator) handleSafetyTimeout(work *generationWork) {
	c.mu.Lock()
	var target *speculativeAttempt
	if work.spec != nil && work.spec.current != nil && !work.spec.current.adopted {
		target = work.spec.current
	}
	c.mu.Unlock()
	if target != nil {
		_ = c.discardSpeculative(work, target, "timeout", true)
	}
}
