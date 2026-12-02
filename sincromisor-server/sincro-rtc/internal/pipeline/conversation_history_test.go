package pipeline

import (
	"context"
	"slices"
	"testing"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

func TestOverlappingTurnsKeepAllConfirmedMessages(t *testing.T) {
	factory := &fakeFactory{t: t}
	c := newTestCoordinator(t, factory)
	if err := c.Start(context.Background(), "overlap", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	set := factory.setAt(t, 0)
	respond := set.processor.onRequest
	requests := make(chan protocol.ProcessorRequest, 1)
	set.processor.onRequest = func(request protocol.ProcessorRequest) { requests <- request }
	recognize := func(id int64) protocol.ProcessorRequest {
		set.extractor.results <- extractionForTest("overlap", id, id, true, []byte{0, 0})
		receive(t, c.TextResults())
		return receive(t, requests)
	}
	first, second := recognize(1), recognize(2)
	want := []protocol.ChatMessage{first.RequestMessage, second.RequestMessage}
	for _, request := range []protocol.ProcessorRequest{first, second} {
		respond(request)
		want = append(want, receive(t, c.TextResults()).Value)
		receiveSynthesis(t, c)
	}
	third := recognize(3)
	want = append(want, third.RequestMessage)
	if !slices.Equal(third.History.Messages, want) {
		t.Fatalf("third request history = %v, want %v", third.History.Messages, want)
	}
}
