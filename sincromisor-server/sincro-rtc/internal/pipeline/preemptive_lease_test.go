package pipeline

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"

	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

func TestConfirmedLeaseGenerationAndMode(t *testing.T) {
	for _, mode := range []string{"chat", "sincro"} {
		for _, reset := range []bool{true, false} {
			t.Run(mode+map[bool]string{true: "/reset", false: "/close"}[reset], func(t *testing.T) {
				factory := &fakeFactory{t: t}
				c := newTestCoordinator(t, factory)
				limiter := NewPreemptiveLimiter(1, nil)
				if err := c.ConfigurePreemptive(PreemptiveConfig{Enabled: true, Limiter: limiter}); err != nil {
					t.Fatal(err)
				}
				if err := c.Start(context.Background(), "lease", mode); err != nil {
					t.Fatal(err)
				}
				defer c.Close()
				c.mu.Lock()
				work := c.work
				c.mu.Unlock()
				set := factory.setAt(t, 0)
				requests := make(chan protocol.ProcessorRequest, 1)
				set.processor.onRequest = func(req protocol.ProcessorRequest) { requests <- req }
				set.extractor.results <- extractionForTest("lease", 1, 1, true, pcmBytesForMS(200))
				receive(t, c.TextResults())
				req := receive(t, requests)
				_, active := limiter.Snapshot()
				want := 0
				if mode == "chat" {
					want = 1
				}
				if active != want {
					t.Fatalf("confirmed active=%d, want %d", active, want)
				}
				if mode == "sincro" {
					lease, _, reason := limiter.TryAcquireSpeculative()
					if lease == nil {
						t.Fatalf("chat speculation blocked: %s", reason)
					}
					lease.ReleaseDiscarded(false)
				}
				if reset {
					set.emit(pclient.Event{Service: pclient.ServiceProcessor, Kind: pclient.EventRemoteClose})
					waitForGeneration(t, c, 2)
				} else {
					_ = c.Close()
				}
				// 終了済み世代からの遅延した確定要求はリースを取得できない。
				if c.sendConfirmedProcessorRequest(work, set.processor, protocol.RecognizerResult{}, req.RequestMessage, nil) {
					t.Fatal("stale generation accepted")
				}
				if _, active := limiter.Snapshot(); active != 0 {
					t.Fatalf("confirmed lease leaked: %d", active)
				}
			})
		}
	}
}

func TestSpeculativeSendFailureIsNotDiscarded(t *testing.T) {
	var logs bytes.Buffer
	factory := &fakeFactory{t: t}
	c, err := NewCoordinator(factory, slog.New(slog.NewJSONHandler(&logs, nil)))
	if err != nil {
		t.Fatal(err)
	}
	limiter := NewPreemptiveLimiter(1, nil)
	if err := c.ConfigurePreemptive(PreemptiveConfig{Enabled: true, PauseDuration: time.Millisecond, Limiter: limiter}); err != nil {
		t.Fatal(err)
	}
	if err := c.Start(context.Background(), "spec-send-failure", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	set := factory.setAt(t, 0)
	set.processor.onRequest = func(protocol.ProcessorRequest) {}
	set.processor.requestError = errors.New("send failed")
	set.extractor.results <- extractionForTest("spec-send-failure", 1, 1, false, pcmBytesForMS(200))
	receive(t, c.TextResults())
	waitForGeneration(t, c, 2)
	_ = c.Close()
	if spec, confirmed := limiter.Snapshot(); spec != 0 || confirmed != 0 {
		t.Fatalf("leases leaked: %d, %d", spec, confirmed)
	}
	if strings.Contains(logs.String(), `"event":"preemptive_llm_started"`) || strings.Contains(logs.String(), `"event":"preemptive_llm_discarded"`) {
		t.Fatalf("unstarted attempt counted: %s", logs.String())
	}
}

func TestPreemptiveSkippedAndCancelledDropEventFields(t *testing.T) {
	var logs bytes.Buffer
	factory := &fakeFactory{t: t}
	c, err := NewCoordinator(factory, slog.New(slog.NewJSONHandler(&logs, nil)))
	if err != nil {
		t.Fatal(err)
	}
	limiter := NewPreemptiveLimiter(1, nil)
	confirmed := limiter.AcquireConfirmed()
	defer confirmed.Release(false)
	if err := c.ConfigurePreemptive(PreemptiveConfig{Enabled: true, PauseDuration: time.Millisecond, Limiter: limiter}); err != nil {
		t.Fatal(err)
	}
	if err := c.Start(context.Background(), "event-fields", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	set := factory.setAt(t, 0)
	set.extractor.results <- extractionForTest("event-fields", 1, 1, false, pcmBytesForMS(200))
	receive(t, c.TextResults())
	waitFor(t, func() bool { return c.preemptiveSkipped.Load() == 1 })
	c.logCancelledDrop(pclient.ServiceProcessor, 1, 1)
	_ = c.Close()
	for _, event := range []string{"preemptive_llm_skipped", "utterance_cancel_stale_dropped"} {
		if !strings.Contains(logs.String(), `"event":"`+event+`"`) {
			t.Fatalf("missing event %s: %s", event, logs.String())
		}
	}
}
