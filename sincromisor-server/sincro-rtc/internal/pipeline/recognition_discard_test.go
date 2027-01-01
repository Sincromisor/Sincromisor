package pipeline

import (
	"context"
	"testing"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

func TestEmptyConfirmedRecognitionDoesNotStartTurn(t *testing.T) {
	for _, mode := range []string{"chat", "sincro"} {
		t.Run(mode, func(t *testing.T) {
			factory := &fakeFactory{t: t}
			c := newTestCoordinator(t, factory)
			if err := c.Start(context.Background(), "empty", mode); err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			set := factory.setAt(t, 0)
			requests := make(chan protocol.ProcessorRequest, 8)
			set.processor.onRequest = func(req protocol.ProcessorRequest) { requests <- req }
			texts := []string{"", "　\t", "。！？", "\u200b", "</s>", "うん"}
			set.recognizer.onExtraction = func(value protocol.ExtractorResult) {
				set.recognizer.results <- protocol.RecognizerResult{
					SessionID: value.SessionID, SpeechID: value.SpeechID, SequenceID: value.SequenceID,
					Confirmed: value.Confirmed, Result: []protocol.RecognitionToken{{Text: texts[value.SpeechID-1]}},
				}
			}
			for index, text := range texts {
				id := int64(index + 1)
				set.extractor.results <- extractionForTest("empty", id, id, true, pcmBytesForMS(200))
				out := receive(t, c.TextResults())
				if text != "うん" && out.Value.Message != "" {
					t.Fatalf("invalid recognition was displayed: %+v", out)
				}
			}
			// 次の有効発話まで処理済みなので、無効な要求や履歴が残っていればこの順序で検出できる。
			req := receive(t, requests)
			if !req.Confirmed || req.RequestMessage.Message != "うん" ||
				len(req.History.Messages) != 1 || req.History.Messages[0] != req.RequestMessage ||
				len(requests) != 0 {
				t.Fatalf("unexpected processor request: %+v", req)
			}
		})
	}
}

func TestEmptyFinalRecognitionDiscardsSpeculation(t *testing.T) {
	factory := &fakeFactory{t: t}
	c := newTestCoordinator(t, factory)
	limiter := NewPreemptiveLimiter(1, nil)
	if err := c.ConfigurePreemptive(PreemptiveConfig{
		Enabled: true, PauseDuration: 10 * time.Millisecond,
		SafetyTimeout: 2 * time.Second, Limiter: limiter,
	}); err != nil {
		t.Fatal(err)
	}
	if err := c.Start(context.Background(), "empty-final", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	set := factory.setAt(t, 0)
	requests := make(chan protocol.ProcessorRequest, 4)
	cancels := make(chan protocol.PipelineCancelControl, 4)
	commits := make(chan protocol.PipelineCommitControl, 4)
	set.processor.onRequest = func(req protocol.ProcessorRequest) { requests <- req }
	set.processor.onCancel = func(ctrl protocol.PipelineCancelControl) { cancels <- ctrl }
	set.processor.onCommit = func(ctrl protocol.PipelineCommitControl) { commits <- ctrl }
	set.recognizer.onExtraction = func(value protocol.ExtractorResult) {
		text := "はい"
		if value.SpeechID == 1 && value.Confirmed {
			text = ""
		}
		set.recognizer.results <- protocol.RecognizerResult{
			SessionID: value.SessionID, SpeechID: value.SpeechID, SequenceID: value.SequenceID,
			Confirmed: value.Confirmed, Result: []protocol.RecognitionToken{{Text: text}},
		}
	}
	set.extractor.results <- extractionForTest("empty-final", 1, 1, false, pcmBytesForMS(200))
	partial := receive(t, c.TextResults())
	spec := receive(t, requests)
	if spec.Confirmed {
		t.Fatal("expected speculative request")
	}
	buffered := responseForCancelTest(spec)
	buffered.Confirmed = false
	set.processor.results <- buffered
	waitFor(t, func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.work.spec.current != nil && len(c.work.spec.current.buffered) == 1
	})
	set.extractor.results <- extractionForTest("empty-final", 1, 2, true, pcmBytesForMS(200))
	final := receive(t, c.TextResults())
	if !final.Confirmed || final.Value.Message != "" || final.Value.MessageID != partial.Value.MessageID {
		t.Fatalf("expected removal of partial message: %+v", final)
	}
	cancel := receive(t, cancels)
	if cancel.AttemptID == nil || *cancel.AttemptID != spec.AttemptID {
		t.Fatalf("speculative cancel: %+v", cancel)
	}
	// 取消前に生成された遅着応答も出力や履歴へ採用しない。
	set.processor.results <- buffered
	set.extractor.results <- extractionForTest("empty-final", 2, 3, true, pcmBytesForMS(200))
	receive(t, c.TextResults())
	req := receive(t, requests)
	if !req.Confirmed || req.RequestMessage.Message != "はい" || len(req.History.Messages) != 1 ||
		len(commits) != 0 || len(requests) != 0 || len(c.SynthResults()) != 0 {
		t.Fatalf("unexpected next request: %+v", req)
	}
}
