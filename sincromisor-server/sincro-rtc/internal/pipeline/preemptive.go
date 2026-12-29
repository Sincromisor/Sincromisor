package pipeline

import (
	"errors"
	"time"

	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

const (
	// defaultPreemptivePauseDuration は暫定認識後に発話休止とみなす既定待機時間である。
	defaultPreemptivePauseDuration = 250 * time.Millisecond
	// defaultPreemptiveSafetyTimeout は未採用の投機的試行を安全に打ち切る既定上限時間である。
	defaultPreemptiveSafetyTimeout = 15 * time.Second
	// maxSpeculativeBufferedChunks は採用前の一試行で保留できるProcessorResultの最大件数である。
	maxSpeculativeBufferedChunks = 64
)

// PreemptiveConfig は投機的LLM生成の有効可否・待機時間・プロセス共有リミッターを保持する。
type PreemptiveConfig struct {
	// Enabled はchatモードでの投機的LLM生成を有効にするかを表す。既定はfalse。
	Enabled bool
	// PauseDuration は暫定認識後に新規抽出差分がない休止期間として投機を開始する待機時間である。
	PauseDuration time.Duration
	// SafetyTimeout は未採用投機を自動破棄して通常経路へフォールバックする安全タイムアウトである。
	SafetyTimeout time.Duration
	// Limiter はプロセス全体で同時投機数・確定優先・クールダウンを調停する共有リミッターである。
	Limiter *PreemptiveLimiter
}

type speculativeCandidate struct {
	active     bool
	speechID   int64
	sequenceID int64
	message    protocol.ChatMessage
}

type speculativeAttempt struct {
	speechID   int64
	sequenceID int64
	attemptID  int64
	inputText  string
	lease      *SpeculativeLease
	buffered   []protocol.ProcessorResult
	completed  bool
	adopted    bool
	flushed    bool
	failed     bool
	cancelled  bool
}

type confirmedLeaseEntry struct {
	speechID int64
	lease    *ConfirmedLease
}

// speculativeState は1世代内の投機的生成状態と確定応答リースを保持する。Coordinator.mu 下で保護する。
type speculativeState struct {
	latestExtractionSeq int64
	hasAttempted        bool
	attemptedSpeechID   int64
	skipLoggedSpeechID  int64
	hasSkipLogged       bool
	candidate           speculativeCandidate
	current             *speculativeAttempt
	confirmedLeases     map[int64]confirmedLeaseEntry
}

func newSpeculativeState() *speculativeState {
	return &speculativeState{
		latestExtractionSeq: -1,
		confirmedLeases:     make(map[int64]confirmedLeaseEntry),
	}
}

// ConfigurePreemptive はStart前に投機的LLM生成設定を登録する。
// 有効化時にLimiterが未指定ならプロセス内ローカルの上限1リミッターを補う。
func (c *Coordinator) ConfigurePreemptive(cfg PreemptiveConfig) error {
	if cfg.PauseDuration < 0 || cfg.SafetyTimeout < 0 {
		return errors.New("preemptive durations must not be negative")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.started {
		return errors.New("preemptive configuration cannot change after start")
	}
	if cfg.PauseDuration == 0 {
		cfg.PauseDuration = defaultPreemptivePauseDuration
	}
	if cfg.SafetyTimeout == 0 {
		cfg.SafetyTimeout = defaultPreemptiveSafetyTimeout
	}
	if cfg.Enabled && cfg.Limiter == nil {
		cfg.Limiter = NewPreemptiveLimiter(1, nil)
	}
	c.preemptive = cfg
	return nil
}

// handleExtractionForSpeculativeLocked はacceptExtraction内のmu下で最新通番を更新し、
// 未開始の休止候補を消去する。!Confirmedの新規差分到着時のみ未採用投機を返して継続破棄させる。
func (work *generationWork) handleExtractionForSpeculativeLocked(value protocol.ExtractorResult) (*speculativeAttempt, bool) {
	if work.spec == nil {
		return nil, false
	}
	work.spec.latestExtractionSeq = value.SequenceID
	cancelTimer := work.spec.candidate.active
	work.spec.candidate = speculativeCandidate{}
	if value.Confirmed {
		return nil, cancelTimer
	}
	cur := work.spec.current
	if cur != nil && !cur.adopted && !cur.cancelled && !cur.failed && cur.speechID == value.SpeechID {
		return cur, true
	}
	return nil, cancelTimer
}

// scheduleSpeculativeCandidate は休止検出タイマーの予約可否を判定し、予約が必要なら待機時間を返す。
func (c *Coordinator) scheduleSpeculativeCandidate(
	work *generationWork,
	value protocol.RecognizerResult,
	message protocol.ChatMessage,
) (time.Duration, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.preemptive.Enabled || c.talkMode != "chat" || c.work != work || work.spec == nil {
		return 0, false
	}
	if meaningfulRuneCount(message.Message) == 0 || work.spec.latestExtractionSeq > value.SequenceID {
		return 0, false
	}
	if work.spec.current != nil && !work.spec.current.adopted && !work.spec.current.cancelled && !work.spec.current.failed {
		return 0, false
	}
	if work.spec.hasAttempted && work.spec.attemptedSpeechID == value.SpeechID {
		if !work.spec.hasSkipLogged || work.spec.skipLoggedSpeechID != value.SpeechID {
			work.spec.hasSkipLogged = true
			work.spec.skipLoggedSpeechID = value.SpeechID
			count := c.preemptiveSkipped.Add(1)
			c.logger.Info("preemptive_llm_skipped", "event", "preemptive_llm_skipped",
				"session_id", c.sessionID, "generation", work.number,
				"speech_id", value.SpeechID, "reason", "already_attempted", "count", count)
		}
		return 0, false
	}
	work.spec.candidate = speculativeCandidate{
		active: true, speechID: value.SpeechID, sequenceID: value.SequenceID, message: message,
	}
	return c.preemptive.PauseDuration, true
}

// startSpeculativeAttempt は休止タイマー満了時にrecognizerLoopから呼ばれ、上限判定後に投機要求を1回発行する。
func (c *Coordinator) startSpeculativeAttempt(work *generationWork, processor ProcessorClient) (time.Duration, bool) {
	c.mu.Lock()
	if !c.preemptive.Enabled || c.talkMode != "chat" || c.work != work || work.spec == nil || !work.spec.candidate.active {
		c.mu.Unlock()
		return 0, false
	}
	cand := work.spec.candidate
	work.spec.candidate = speculativeCandidate{}
	if work.spec.latestExtractionSeq > cand.sequenceID ||
		(work.spec.current != nil && !work.spec.current.adopted && !work.spec.current.cancelled && !work.spec.current.failed) {
		c.mu.Unlock()
		return 0, false
	}
	if work.spec.hasAttempted && work.spec.attemptedSpeechID == cand.speechID {
		count := c.preemptiveSkipped.Add(1)
		c.mu.Unlock()
		c.logger.Info("preemptive_llm_skipped", "event", "preemptive_llm_skipped",
			"session_id", c.sessionID, "generation", work.number,
			"speech_id", cand.speechID, "reason", "already_attempted", "count", count)
		return 0, false
	}
	lease, activeCount, skipReason := c.preemptive.Limiter.TryAcquireSpeculative()
	if lease == nil {
		count := c.preemptiveSkipped.Add(1)
		c.mu.Unlock()
		c.logger.Info("preemptive_llm_skipped", "event", "preemptive_llm_skipped",
			"session_id", c.sessionID, "generation", work.number,
			"speech_id", cand.speechID, "reason", skipReason, "count", count)
		return 0, false
	}
	work.attemptID++
	attemptID := work.attemptID
	// 確定採用時のvalidateProcessor履歴照合と完全一致させるため、確定時と同じ履歴形状を組み立てる。
	history := append(cloneMessages(c.history), cand.message)
	req := protocol.ProcessorRequest{
		AttemptID: attemptID, SessionID: c.sessionID, SequenceID: cand.sequenceID,
		Confirmed: false, SpeakerRole: c.speakerIdentity().Role,
		History: protocol.ChatHistory{Messages: history}, RequestMessage: cand.message,
	}
	if work.known == nil {
		work.known = make(map[int64]*attemptState)
	}
	work.known[attemptID] = &attemptState{speechID: cand.speechID, speculative: true}
	work.conv.rememberRequest(req)
	attempt := &speculativeAttempt{
		speechID: cand.speechID, sequenceID: cand.sequenceID, attemptID: attemptID,
		inputText: cand.message.Message, lease: lease,
	}
	work.spec.hasAttempted = true
	work.spec.attemptedSpeechID = cand.speechID
	work.spec.current = attempt
	safetyTimeout := c.preemptive.SafetyTimeout
	c.mu.Unlock()

	if err := processor.SendRequest(work.ctx, req); err != nil {
		// 送信失敗は開始済み試行に数えず、世代回収でも破棄を計上しない。
		c.mu.Lock()
		attempt.failed = true
		if work.spec.current == attempt {
			work.spec.current = nil
		}
		c.mu.Unlock()
		lease.ReleaseDiscarded(true)
		c.runtimeFailure(work, pclient.ServiceProcessor, "send_request", "write_failed", "speech_id", cand.speechID)
		return 0, false
	}
	startedCount := c.preemptiveStarted.Add(1)
	c.logger.Info("preemptive_llm_started", "event", "preemptive_llm_started",
		"session_id", req.SessionID, "generation", work.number,
		"speech_id", cand.speechID, "attempt_id", attemptID,
		"count", startedCount, "active_speculative", activeCount)
	return safetyTimeout, true
}

// tryAdoptSpeculativeOnConfirm は確定認識と投機入力を厳密比較し、一致なら採用、不一致なら破棄して通常経路へ進める。
func (c *Coordinator) tryAdoptSpeculativeOnConfirm(
	work *generationWork,
	processor ProcessorClient,
	message protocol.ChatMessage,
) (adopted bool, err error) {
	c.mu.Lock()
	if c.work != work || !c.runningGenerationLocked(work.number) || work.spec == nil || work.spec.current == nil {
		c.mu.Unlock()
		return false, nil
	}
	cur := work.spec.current
	if cur.adopted || cur.cancelled || cur.failed {
		if cur.speechID == message.SpeechID {
			work.spec.current = nil
		}
		c.mu.Unlock()
		return false, nil
	}
	if cur.speechID != message.SpeechID || cur.inputText != message.Message {
		c.mu.Unlock()
		_ = c.discardSpeculative(work, cur, "text_mismatch", true)
		return false, nil
	}
	cur.adopted = true
	bufferedCount := len(cur.buffered)
	completedBefore := cur.completed
	if state := work.known[cur.attemptID]; state != nil {
		state.speculative = false
	}
	if completedBefore {
		cur.lease.ReleaseAdoptedCompleted()
	} else if promoted := cur.lease.PromoteToConfirmed(); promoted != nil {
		work.spec.confirmedLeases[cur.attemptID] = confirmedLeaseEntry{speechID: cur.speechID, lease: promoted}
	}
	sessionID := c.sessionID
	c.mu.Unlock()

	commit := protocol.PipelineCommitControl{
		Control: "commit", SessionID: sessionID, SpeechID: cur.speechID, AttemptID: cur.attemptID,
	}
	if err := processor.SendCommit(work.ctx, commit); err != nil {
		c.releaseConfirmedLease(work, cur.attemptID, false)
		c.runtimeFailure(work, pclient.ServiceProcessor, "send_commit", "write_failed", "speech_id", cur.speechID)
		return false, err
	}
	adoptedCount := c.preemptiveAdopted.Add(1)
	c.logger.Info("preemptive_llm_adopted", "event", "preemptive_llm_adopted",
		"session_id", sessionID, "generation", work.number,
		"speech_id", cur.speechID, "attempt_id", cur.attemptID,
		"buffered_chunks", bufferedCount, "completed_before_confirm", completedBefore,
		"count", adoptedCount)
	work.signalAdopt()
	return true, nil
}
