package pipeline

import (
	"context"
	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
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

func TestResetDuringConfirmedTextPublication(t *testing.T) {
	for _, stage := range []string{"recognition", "response"} {
		t.Run(stage, func(t *testing.T) {
			f := &fakeFactory{t: t}
			c := newTestCoordinator(t, f)
			waiter := newControlledWaiter()
			c.wait = waiter.wait
			if err := c.Start(context.Background(), "history-reset", "chat"); err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			set := f.setAt(t, 0)
			requests := make(chan protocol.ProcessorRequest, 1)
			respond := set.processor.onRequest
			set.processor.onRequest = func(r protocol.ProcessorRequest) { requests <- r }
			synthesized := make(chan bool, 1)
			set.synth.onResult = func(protocol.ProcessorResult) { synthesized <- true }
			extraction := extractionForTest("history-reset", 1, 1, true, []byte{0, 0})
			var request protocol.ProcessorRequest
			if stage == "response" {
				set.extractor.results <- extraction
				receive(t, c.TextResults())
				request = receive(t, requests)
				waiter.discardOutputRequests(t, 1)
			}
			// 消費側を止め、対象の確定文字がキュー枠を待ち始めたところで切断する。
			for range cap(c.textOut) {
				c.textOut <- Output[protocol.ChatMessage]{Generation: 1}
			}
			if stage == "response" {
				respond(request)
			} else {
				set.extractor.results <- extraction
			}
			waiter.discardOutputRequests(t, 1)
			go c.requestReset(1, pclient.ServiceProcessor, "test")
			waitForGeneration(t, c, 2)
			c.mu.Lock()
			history := cloneMessages(c.history)
			c.mu.Unlock()
			var want []protocol.ChatMessage
			if stage == "response" {
				want = []protocol.ChatMessage{request.RequestMessage}
			}
			if !slices.Equal(history, want) || len(c.textOut) != 0 || len(requests) != 0 || len(synthesized) != 0 {
				t.Fatalf("history=%v, waiting text=%d requests=%d synthesis=%d", history, len(c.textOut), len(requests), len(synthesized))
			}
			// 同じ旧世代が後から出力ロックへ入っても、正常受理として次段へ返さない。
			if _, accepted, err := c.publishText(1, pclient.ServiceProcessor, protocol.ChatMessage{}, true); err != nil || accepted {
				t.Fatalf("late publication: accepted=%t err=%v", accepted, err)
			}
		})
	}
}

func TestResetReservesBeforeCommittingGeneration(t *testing.T) {
	c := newTestCoordinator(t, &fakeFactory{t: t})
	if err := c.Start(context.Background(), "history-barrier", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	// 配送側が出力ロックを保持する間に再初期化を予約し、両者の確定順を固定する。
	func() {
		c.outputMu.Lock()
		defer c.outputMu.Unlock()
		go c.requestReset(1, pclient.ServiceProcessor, "test")
		waitFor(t, func() bool { c.mu.Lock(); defer c.mu.Unlock(); return c.resetting })
		if err := c.SubmitPCM(make([]byte, pcmFrameBytes)); err != ErrPipelineUnavailable {
			t.Fatalf("reserved reset accepts input: %v", err)
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.state != StateRunning || c.generation != 1 || c.runningGenerationLocked(1) || c.work.ctx.Err() == nil {
			t.Fatalf("invalid reservation: state=%s generation=%d", c.state, c.generation)
		}
	}()
	waitForGeneration(t, c, 2)
}
