package pipeline

import (
	"context"
	"errors"
	"testing"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

func TestCoordinatorRepeatedCancelRetainsGenerationAndHistory(t *testing.T) {
	factory := &fakeFactory{t: t}
	c := newTestCoordinator(t, factory)
	if err := c.Start(context.Background(), "cancel-session", "sincro"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	set := factory.setAt(t, 0)
	requests := make(chan protocol.ProcessorRequest, 1)
	synthesized := make(chan protocol.ProcessorResult, 1)
	set.processor.onRequest = func(request protocol.ProcessorRequest) { requests <- request }
	set.synth.onResult = func(result protocol.ProcessorResult) { synthesized <- result }
	for id := int64(1); id <= 4; id++ {
		set.extractor.results <- extractionForTest("cancel-session", id, id, true, []byte{0, 0})
		user := receive(t, c.TextResults())
		request := receive(t, requests)
		if request.AttemptID != id || len(request.History.Messages) != int(id) || user.Value.MessageType != "user" {
			t.Fatalf("request after cancellation = %+v", request)
		}
		result := responseForCancelTest(request)
		if id == 4 {
			result.EndOfResponse = true
			result.History.Messages = append(cloneMessages(request.History.Messages), result.ResponseMessage)
			set.processor.results <- result
			if got := receive(t, c.TextResults()); got.Generation != 1 || !got.Confirmed {
				t.Fatalf("normal result = %+v", got)
			}
			receive(t, synthesized)
			break
		}
		set.processor.results <- result
		receive(t, synthesized)
		if err := c.CancelUtterance(id, &request.AttemptID, "superseded"); err != nil {
			t.Fatal(err)
		}
		result.EndOfResponse = true
		result.History.Messages = append(cloneMessages(request.History.Messages), result.ResponseMessage)
		set.processor.results <- result
		set.synth.results <- protocol.SynthesizerChunk{AttemptID: id, SpeechID: id, RequestID: id, Cancelled: true, Final: true, PCM: []byte{}, MoraQueue: []protocol.SynthesizerMora{}}
		waitFor(t, func() bool { c.mu.Lock(); defer c.mu.Unlock(); return c.work.synthesisReceived == uint64(id) })
	}
	if factory.count() != 1 {
		t.Fatal("cancelled generation was reset")
	}
}

func responseForCancelTest(request protocol.ProcessorRequest) protocol.ProcessorResult {
	text := "応答"
	return protocol.ProcessorResult{AttemptID: request.AttemptID, SessionID: request.SessionID, SequenceID: request.SequenceID, Confirmed: true, History: request.History, RequestMessage: request.RequestMessage, ResponseMessage: protocol.ChatMessage{SpeechID: request.RequestMessage.SpeechID, MessageType: "system", MessageID: "answer", Message: text}, VoiceText: &text}
}

func TestCancelledOutstandingSynthesisSurvivesFIFORetirement(t *testing.T) {
	work := &generationWork{number: 1, conv: newConversation("session"), known: map[int64]*attemptState{1: {speechID: 1, pending: 1}}}
	c := &Coordinator{work: work}
	work.recordCancel(protocol.PipelineCancelControl{SpeechID: 1})
	for speech := int64(2); speech <= 66; speech++ {
		work.recordCancel(protocol.PipelineCancelControl{SpeechID: speech})
	}
	if len(work.cancelled) != 64 || !c.IsCancelled(1, 1, 1) {
		t.Fatal("outstanding cancellation was lost")
	}
	c.finishSynthesis(work, 1)
	if c.IsCancelled(1, 1, 1) || len(work.known) != 0 {
		t.Fatal("completed cancellation retained an outstanding request")
	}
}

func TestCoordinatorCancelIdempotencyAndSendFailureFallback(t *testing.T) {
	t.Run("unknown and already completed IDs are idempotent no-ops", func(t *testing.T) {
		factory := &fakeFactory{t: t}
		c := newTestCoordinator(t, factory)
		if err := c.Start(context.Background(), "cancel-idem", "sincro"); err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		set := factory.setAt(t, 0)
		unknownAttempt := int64(99)
		if err := c.CancelUtterance(99, &unknownAttempt, "client_cancel"); err != nil {
			t.Fatalf("unknown cancel error = %v", err)
		}
		set.extractor.results <- extractionForTest("cancel-idem", 1, 1, true, []byte{0, 0})
		_ = receive(t, c.TextResults())
		_ = receive(t, c.TextResults())
		_ = receive(t, c.SynthResults())
		_ = receive(t, c.SynthResults())
		// 既完了IDの重複キャンセルでもエラーや世代再初期化を起こさない。
		attempt := int64(1)
		if err := c.CancelUtterance(1, &attempt, "barge_in"); err != nil {
			t.Fatalf("completed cancel error = %v", err)
		}
		if err := c.CancelUtterance(1, &attempt, "barge_in"); err != nil {
			t.Fatalf("duplicate cancel error = %v", err)
		}
		if factory.count() != 1 {
			t.Fatalf("factory.count() = %d; want 1", factory.count())
		}
	})

	t.Run("SendCancel failure triggers generation reset", func(t *testing.T) {
		factory := &fakeFactory{t: t}
		c := newTestCoordinator(t, factory)
		if err := c.Start(context.Background(), "cancel-fail", "sincro"); err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		set := factory.setAt(t, 0)
		requests := make(chan protocol.ProcessorRequest, 1)
		set.processor.onRequest = func(request protocol.ProcessorRequest) { requests <- request }
		set.processor.cancelError = errors.New("write failed")

		set.extractor.results <- extractionForTest("cancel-fail", 1, 1, true, []byte{0, 0})
		_ = receive(t, c.TextResults())
		req := receive(t, requests)
		if err := c.CancelUtterance(1, &req.AttemptID, "barge_in"); err == nil {
			t.Fatal("CancelUtterance() error = nil; want write failure")
		}
		waitFor(t, func() bool { return factory.count() >= 2 })
	})
}
