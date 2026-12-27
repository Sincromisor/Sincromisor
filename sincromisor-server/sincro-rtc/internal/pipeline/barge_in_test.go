package pipeline

import (
	"context"
	"sync"
	"testing"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

func pcmBytesForMS(ms int) []byte {
	return make([]byte, ms*bargeInSamplesPerMS*2)
}

func TestCoordinatorBargeInTriggersDuringGenerationAndSuppressesShortNoise(t *testing.T) {
	factory := &fakeFactory{t: t}
	c := newTestCoordinator(t, factory)
	var mu sync.Mutex
	var events []BargeInEvent
	if err := c.ConfigureBargeIn(BargeInConfig{Enabled: true, MinSpeechMS: 200}, func(event BargeInEvent) bool {
		targets := c.ActiveResponseSpeechIDs(event.TriggerSpeechID)
		if len(targets) == 0 {
			return false
		}
		mu.Lock()
		events = append(events, event)
		mu.Unlock()
		for _, id := range targets {
			if err := c.CancelUtterance(id, nil, "barge_in"); err != nil {
				t.Errorf("CancelUtterance(%d) error = %v", id, err)
			}
		}
		return true
	}); err != nil {
		t.Fatal(err)
	}
	if err := c.Start(context.Background(), "barge-session", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()

	set := factory.setAt(t, 0)
	requests := make(chan protocol.ProcessorRequest, 4)
	set.processor.onRequest = func(request protocol.ProcessorRequest) { requests <- request }
	var cancelMu sync.Mutex
	var processorCancels []protocol.PipelineCancelControl
	var synthCancels []protocol.PipelineCancelControl
	set.processor.onCancel = func(control protocol.PipelineCancelControl) {
		cancelMu.Lock()
		processorCancels = append(processorCancels, control)
		cancelMu.Unlock()
	}
	set.synth.onCancel = func(control protocol.PipelineCancelControl) {
		cancelMu.Lock()
		synthCancels = append(synthCancels, control)
		cancelMu.Unlock()
	}

	// Recognizer の応答をシーケンス別に制御する。
	tokensBySeq := map[int64]string{
		1: "最初の質問です",
		2: "雑音",   // 1パケット目のみ（PRE_ROLLのみ・継続発話0ms）→ 抑止されるべき
		3: "、。",   // 2パケット目で継続200msあるが記号のみ → 抑止されるべき
		4: "あ",    // 3パケット目で継続400msあるが暫定1文字のみ → 抑止されるべき
		5: "ちょっと", // 継続600ms + 暫定2文字以上 → partial_transcript で発火すべき
		6: "ちょっと待って別の質問",
	}
	set.recognizer.onExtraction = func(value protocol.ExtractorResult) {
		text := tokensBySeq[value.SequenceID]
		set.recognizer.results <- protocol.RecognizerResult{
			SessionID: value.SessionID, SpeechID: value.SpeechID, SequenceID: value.SequenceID,
			StartAt: value.StartAt, Confirmed: value.Confirmed,
			Result: []protocol.RecognitionToken{{Text: text}},
		}
	}

	// 発話1を確定し、LLM応答生成中（未完了）の状態にする。
	set.extractor.results <- extractionForTest("barge-session", 1, 1, true, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	req1 := receive(t, requests)
	if req1.RequestMessage.SpeechID != 1 {
		t.Fatalf("req1 speech_id = %d; want 1", req1.RequestMessage.SpeechID)
	}

	// 1パケット目のみの短い突発雑音（たとえ2文字誤認識しても継続PCM=0msなので不発）。
	set.extractor.results <- extractionForTest("barge-session", 2, 2, false, pcmBytesForMS(500))
	_ = receive(t, c.TextResults())
	// 2パケット目で継続200msになるが、記号のみでは不発。
	set.extractor.results <- extractionForTest("barge-session", 2, 3, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	// 3パケット目で継続400msだが、暫定1文字のみでは不発。
	set.extractor.results <- extractionForTest("barge-session", 2, 4, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())

	mu.Lock()
	if len(events) != 0 {
		t.Fatalf("unexpected early barge-in events = %+v", events)
	}
	mu.Unlock()
	if c.IsCancelled(1, 1, req1.AttemptID) {
		t.Fatal("speech 1 should not be cancelled by suppressed noise")
	}

	// 継続600ms以上かつ有効暫定認識2文字以上で partial_transcript 発火。
	set.extractor.results <- extractionForTest("barge-session", 2, 5, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())

	waitFor(t, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(events) == 1
	})
	mu.Lock()
	gotEvent := events[0]
	mu.Unlock()
	if gotEvent.TriggerSpeechID != 2 || gotEvent.TriggerReason != "partial_transcript" {
		t.Fatalf("event = %+v; want speech=2 reason=partial_transcript", gotEvent)
	}
	if !c.IsCancelled(1, 1, req1.AttemptID) {
		t.Fatal("speech 1 was not cancelled on barge-in")
	}

	// 下流ProcessorおよびSynthesizerの両方へSendCancelが送出されたことを直接検証する。
	cancelMu.Lock()
	if len(processorCancels) != 1 || processorCancels[0].SpeechID != 1 || processorCancels[0].Reason != "barge_in" {
		t.Fatalf("processorCancels = %+v; want 1 cancel for speech 1 barge_in", processorCancels)
	}
	if len(synthCancels) != 1 || synthCancels[0].SpeechID != 1 || synthCancels[0].Reason != "barge_in" {
		t.Fatalf("synthCancels = %+v; want 1 cancel for speech 1 barge_in", synthCancels)
	}
	cancelMu.Unlock()

	// 旧応答の遅着は無視され、新発話2が確定してLLMへ送られる（履歴に旧応答は入らない）。
	stale := responseForCancelTest(req1)
	stale.EndOfResponse = true
	stale.History.Messages = append(cloneMessages(req1.History.Messages), stale.ResponseMessage)
	set.processor.results <- stale

	set.extractor.results <- extractionForTest("barge-session", 2, 6, true, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	req2 := receive(t, requests)
	if req2.RequestMessage.SpeechID != 2 || len(req2.History.Messages) != 2 {
		t.Fatalf("req2 = %+v; want speech=2 and 2 user messages only", req2)
	}
	for _, msg := range req2.History.Messages {
		if msg.MessageType != "user" {
			t.Fatalf("cancelled assistant response leaked into history: %+v", msg)
		}
	}
	if factory.count() != 1 {
		t.Fatalf("factory.count() = %d; want 1 (no generation reset)", factory.count())
	}
}

func TestCoordinatorBargeInRapidInterruptsRecoverWithoutReset(t *testing.T) {
	factory := &fakeFactory{t: t}
	c := newTestCoordinator(t, factory)
	if err := c.ConfigureBargeIn(BargeInConfig{Enabled: true, MinSpeechMS: 200}, func(event BargeInEvent) bool {
		targets := c.ActiveResponseSpeechIDs(event.TriggerSpeechID)
		if len(targets) == 0 {
			return false
		}
		for _, id := range targets {
			if err := c.CancelUtterance(id, nil, "barge_in"); err != nil {
				t.Errorf("CancelUtterance(%d) error = %v", id, err)
			}
		}
		return true
	}); err != nil {
		t.Fatal(err)
	}
	if err := c.Start(context.Background(), "rapid-barge", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()

	set := factory.setAt(t, 0)
	requests := make(chan protocol.ProcessorRequest, 8)
	synthesized := make(chan protocol.ProcessorResult, 8)
	set.processor.onRequest = func(request protocol.ProcessorRequest) { requests <- request }
	set.synth.onResult = func(result protocol.ProcessorResult) { synthesized <- result }

	// 短時間に4回連続で確定発話（confirmed_transcript）による割り込みを起こし、5回目で通常応答を完了させる。
	for id := int64(1); id <= 5; id++ {
		set.extractor.results <- extractionForTest("rapid-barge", id, id, true, pcmBytesForMS(200))
		_ = receive(t, c.TextResults())
		req := receive(t, requests)
		res := responseForCancelTest(req)
		if id < 5 {
			set.processor.results <- res
			_ = receive(t, c.TextResults())
			_ = receive(t, synthesized)
			continue
		}
		for prev := int64(1); prev <= 4; prev++ {
			set.synth.results <- protocol.SynthesizerChunk{
				AttemptID: prev, SpeechID: prev, RequestID: prev,
				Cancelled: true, Final: true, PCM: []byte{}, MoraQueue: []protocol.SynthesizerMora{},
			}
		}
		res.EndOfResponse = true
		res.History.Messages = append(cloneMessages(req.History.Messages), res.ResponseMessage)
		set.processor.results <- res
		finalText := receive(t, c.TextResults())
		if !finalText.Confirmed || finalText.Value.SpeechID != 5 {
			t.Fatalf("finalText = %+v; want confirmed speech 5", finalText)
		}
		_ = receive(t, synthesized)
	}

	waitFor(t, func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.work.synthesisReceived == 4
	})
	if factory.count() != 1 {
		t.Fatalf("factory.count() = %d; want 1", factory.count())
	}
}

func TestCoordinatorBargeInDisabledOrSincroModeDoesNotInterrupt(t *testing.T) {
	for _, tc := range []struct {
		name     string
		talkMode string
		enabled  bool
	}{
		{name: "disabled in chat mode", talkMode: "chat", enabled: false},
		{name: "enabled config ignored in sincro mode", talkMode: "sincro", enabled: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			factory := &fakeFactory{t: t}
			c := newTestCoordinator(t, factory)
			triggered := false
			if tc.enabled {
				if err := c.ConfigureBargeIn(BargeInConfig{Enabled: true, MinSpeechMS: 0}, func(BargeInEvent) bool {
					triggered = true
					return true
				}); err != nil {
					t.Fatal(err)
				}
			}
			if err := c.Start(context.Background(), "no-barge", tc.talkMode); err != nil {
				t.Fatal(err)
			}
			defer c.Close()

			set := factory.setAt(t, 0)
			requests := make(chan protocol.ProcessorRequest, 4)
			set.processor.onRequest = func(request protocol.ProcessorRequest) { requests <- request }

			set.extractor.results <- extractionForTest("no-barge", 1, 1, true, pcmBytesForMS(200))
			_ = receive(t, c.TextResults())
			req1 := receive(t, requests)

			set.extractor.results <- extractionForTest("no-barge", 2, 2, true, pcmBytesForMS(200))
			_ = receive(t, c.TextResults())
			_ = receive(t, requests)

			if triggered || c.IsCancelled(1, 1, req1.AttemptID) {
				t.Fatalf("barge-in unexpectedly triggered: triggered=%v cancelled=%v", triggered, c.IsCancelled(1, 1, req1.AttemptID))
			}
		})
	}
}
