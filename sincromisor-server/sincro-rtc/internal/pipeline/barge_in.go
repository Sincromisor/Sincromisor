package pipeline

import (
	"errors"
	"slices"
	"unicode"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

const (
	// bargeInPartialMinRunes は暫定認識による割り込みで1文字誤認識や短い相槌を弾く最小有効文字数である。
	bargeInPartialMinRunes = 2
	// bargeInConfirmedMinRunes は確定認識による割り込みで空認識・記号のみを弾く最小有効文字数である。
	bargeInConfirmedMinRunes = 1
	// bargeInSamplesPerMS はExtractorが返す16 kHzモノラルPCMの1ミリ秒あたりサンプル数である。
	bargeInSamplesPerMS = 16
)

// BargeInConfig は応答生成・再生中のユーザー発話再開による割り込み判定条件を保持する。
type BargeInConfig struct {
	// Enabled はchatモードでのBarge-in自動割り込みを有効にするかを表す。
	Enabled bool
	// MinSpeechMS は暫定認識で割り込むために必要な2パケット目以降の最小継続発話時間（ms）である。
	MinSpeechMS int
}

// BargeInEvent は誤割り込み抑止条件を通過したユーザー発話再開の通知を表す。
type BargeInEvent struct {
	// TriggerSpeechID は割り込みの契機となった新規ユーザー発話IDである。
	TriggerSpeechID int64
	// TriggerReason は発火条件の固定分類（"partial_transcript" または "confirmed_transcript"）である。
	TriggerReason string
}

// bargeInTracker は1世代内で発話ごとの継続PCM量と発火済み発話IDを保持する。Coordinatorのmu下で扱う。
type bargeInTracker struct {
	hasSpeech           bool
	speechID            int64
	continuationSamples int64
	hasTriggered        bool
	triggeredSpeechID   int64
}

// ConfigureBargeIn はStart前にBarge-in設定と割り込み実行ハンドラを登録する。
//
// ハンドラはCoordinatorのロックを保持しない状態で同期呼び出しされ、実際に1件以上の応答を
// 中断した場合にtrueを返す。trueを返した発話IDだけは同発話内の後続認識で重複発火させない。
func (c *Coordinator) ConfigureBargeIn(cfg BargeInConfig, handler func(BargeInEvent) bool) error {
	if cfg.MinSpeechMS < 0 {
		return errors.New("barge-in min speech ms must not be negative")
	}
	if cfg.Enabled && handler == nil {
		return errors.New("barge-in handler must not be nil when enabled")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.started {
		return errors.New("barge-in configuration cannot change after start")
	}
	c.bargeIn = cfg
	c.bargeInHandler = handler
	return nil
}

// ActiveResponseSpeechIDs は指定発話IDより前に開始され、まだ未完了・未配送・適用中の応答発話IDを昇順で返す。
// ロック順序は常に outputMu -> mu とし、NextText/NextSynthからSession適用までのin-flight発話も含める。
func (c *Coordinator) ActiveResponseSpeechIDs(beforeSpeechID int64) []int64 {
	c.outputMu.Lock()
	defer c.outputMu.Unlock()
	c.mu.Lock()
	work := c.work
	if work == nil || !c.runningGenerationLocked(work.number) {
		c.mu.Unlock()
		return nil
	}
	var ids []int64
	addLocked := func(speechID int64) {
		if speechID >= beforeSpeechID || slices.Contains(ids, speechID) {
			return
		}
		if work.alreadyCancelled(protocol.PipelineCancelControl{SpeechID: speechID}) {
			return
		}
		ids = append(ids, speechID)
	}
	for _, state := range work.known {
		if !state.cancelled {
			addLocked(state.speechID)
		}
	}
	for speechID, count := range c.inFlightText {
		if count > 0 {
			addLocked(speechID)
		}
	}
	for speechID, count := range c.inFlightSynth {
		if count > 0 {
			addLocked(speechID)
		}
	}
	generation := work.number
	c.mu.Unlock()

	textIDs := peekOutputSpeechIDs(c.textOut, func(v Output[protocol.ChatMessage]) (int64, bool) {
		if v.Generation != generation || v.Confirmed || v.Value.MessageType == "user" {
			return 0, false
		}
		return v.Value.SpeechID, true
	})
	synthIDs := peekOutputSpeechIDs(c.synthOut, func(v Output[protocol.SynthesizerChunk]) (int64, bool) {
		if v.Generation != generation {
			return 0, false
		}
		return v.Value.SpeechID, true
	})
	c.mu.Lock()
	if c.work == work {
		for _, speechID := range textIDs {
			addLocked(speechID)
		}
		for _, speechID := range synthIDs {
			addLocked(speechID)
		}
	}
	c.mu.Unlock()
	slices.Sort(ids)
	return ids
}

// peekOutputSpeechIDs は出力ロック下でキュー順序を保ったまま対象の発話IDだけを収集する。
func peekOutputSpeechIDs[T any](queue chan Output[T], extract func(Output[T]) (int64, bool)) []int64 {
	count := len(queue)
	if count == 0 {
		return nil
	}
	kept := make([]Output[T], 0, count)
	var ids []int64
	for range count {
		select {
		case value := <-queue:
			kept = append(kept, value)
			if speechID, ok := extract(value); ok && !slices.Contains(ids, speechID) {
				ids = append(ids, speechID)
			}
		default:
		}
	}
	for _, value := range kept {
		queue <- value
	}
	return ids
}

// recordExtractionForBargeInLocked はExtractor差分パケットからPRE_ROLLを除いた継続発話PCM量を積算する。
// 呼び出し元はCoordinator.muを保持し、signalRecognition()より前に実行して認識評価との競合を防ぐ。
func (work *generationWork) recordExtractionForBargeInLocked(value protocol.ExtractorResult) {
	tracker := &work.bargeIn
	if !tracker.hasSpeech || tracker.speechID != value.SpeechID {
		// 初回パケットにはSpeechExtractorのPRE_ROLL（最大500ms）が含まれるため、
		// 継続発話時間の起点としてのみ記録し、2パケット目以降の増分だけを加算する。
		tracker.hasSpeech = true
		tracker.speechID = value.SpeechID
		tracker.continuationSamples = 0
		return
	}
	if !value.Confirmed {
		tracker.continuationSamples += int64(len(value.Voice) / 2)
	}
}

// maybeTriggerBargeIn は認識結果と継続発話時間から抑止条件を評価し、成立時はロック外でハンドラを呼ぶ。
func (c *Coordinator) maybeTriggerBargeIn(work *generationWork, value protocol.RecognizerResult, text string) {
	event, handler, ok := c.evaluateBargeIn(work, value, text)
	if !ok || handler == nil {
		return
	}
	var cancelled bool
	c.safeCallback("barge_in", func() { cancelled = handler(event) })
	if cancelled {
		c.markBargeInTriggered(work, event.TriggerSpeechID)
	}
}

func (c *Coordinator) markBargeInTriggered(work *generationWork, speechID int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.work != work {
		return
	}
	work.bargeIn.hasTriggered = true
	work.bargeIn.triggeredSpeechID = speechID
}

func (c *Coordinator) evaluateBargeIn(
	work *generationWork,
	value protocol.RecognizerResult,
	text string,
) (BargeInEvent, func(BargeInEvent) bool, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.bargeIn.Enabled || c.talkMode != "chat" || c.bargeInHandler == nil || c.work != work || !c.runningGenerationLocked(work.number) {
		return BargeInEvent{}, nil, false
	}
	tracker := &work.bargeIn
	if tracker.hasTriggered && tracker.triggeredSpeechID == value.SpeechID {
		return BargeInEvent{}, nil, false
	}
	runes := meaningfulRuneCount(text)
	reason := ""
	if value.Confirmed {
		if runes >= bargeInConfirmedMinRunes {
			reason = "confirmed_transcript"
		}
	} else {
		minSamples := int64(c.bargeIn.MinSpeechMS) * bargeInSamplesPerMS
		hasDuration := minSamples == 0 || (tracker.hasSpeech && tracker.speechID == value.SpeechID && tracker.continuationSamples >= minSamples)
		if runes >= bargeInPartialMinRunes && hasDuration {
			reason = "partial_transcript"
		}
	}
	if reason == "" {
		return BargeInEvent{}, nil, false
	}
	return BargeInEvent{TriggerSpeechID: value.SpeechID, TriggerReason: reason}, c.bargeInHandler, true
}

// meaningfulRuneCount は空白・句読点・記号を除いた実質的な認識文字数を数える。
func meaningfulRuneCount(text string) int {
	count := 0
	for _, r := range text {
		if unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r) {
			continue
		}
		count++
	}
	return count
}
