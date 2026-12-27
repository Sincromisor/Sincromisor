package pipeline

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/vmihailenco/msgpack/v5"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

type preemptiveWSHarness struct {
	t      *testing.T
	states map[pclient.Service]*fixtureServiceState

	extFeed chan protocol.ExtractorResult

	mu              sync.Mutex
	failSpeculative bool
	procRequests    []protocol.ProcessorRequest
	procCommits     []protocol.PipelineCommitControl
	procCancels     []protocol.PipelineCancelControl
	expectedSynth   [][]byte
	synthReceived   [][]byte
	errs            []error
}

func newPreemptiveWSHarness(t *testing.T, failSpeculative bool) (*preemptiveWSHarness, *fixtureResolver) {
	t.Helper()
	h := &preemptiveWSHarness{
		t:               t,
		states:          make(map[pclient.Service]*fixtureServiceState),
		extFeed:         make(chan protocol.ExtractorResult, 8),
		failSpeculative: failSpeculative,
	}
	for _, svc := range []pclient.Service{
		pclient.ServiceExtractor,
		pclient.ServiceRecognizer,
		pclient.ServiceProcessor,
		pclient.ServiceSynthesizer,
	} {
		service := svc
		state := &fixtureServiceState{conns: make(map[*websocket.Conn]struct{})}
		state.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h.serve(service, state, w, r)
		}))
		h.states[service] = state
	}
	return h, newFixtureResolver(t, h.states)
}

func (h *preemptiveWSHarness) Close() {
	for _, state := range h.states {
		state.mu.Lock()
		for conn := range state.conns {
			_ = conn.CloseNow()
		}
		state.mu.Unlock()
		state.server.Close()
	}
}

func (h *preemptiveWSHarness) recordErr(err error) {
	h.mu.Lock()
	h.errs = append(h.errs, err)
	h.mu.Unlock()
}

func (h *preemptiveWSHarness) serve(
	service pclient.Service,
	state *fixtureServiceState,
	w http.ResponseWriter,
	r *http.Request,
) {
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		h.recordErr(err)
		return
	}
	state.mu.Lock()
	state.conns[conn] = struct{}{}
	state.mu.Unlock()
	state.accepted.Add(1)
	state.active.Add(1)
	defer func() {
		_ = conn.CloseNow()
		state.mu.Lock()
		delete(state.conns, conn)
		state.mu.Unlock()
		state.active.Add(-1)
	}()

	ctx := r.Context()
	switch service {
	case pclient.ServiceExtractor:
		if _, _, err := conn.Read(ctx); err != nil {
			return
		}
		for {
			select {
			case <-ctx.Done():
				return
			case item := <-h.extFeed:
				payload, err := msgpack.Marshal(item)
				if err != nil {
					h.recordErr(err)
					return
				}
				if err := conn.Write(ctx, websocket.MessageBinary, payload); err != nil {
					return
				}
			}
		}
	case pclient.ServiceRecognizer:
		for {
			_, payload, err := conn.Read(ctx)
			if err != nil {
				return
			}
			ext, err := protocol.DecodeExtractorResult(payload)
			if err != nil {
				h.recordErr(err)
				return
			}
			res := map[string]any{
				"session_id":  ext.SessionID,
				"speech_id":   ext.SpeechID,
				"sequence_id": ext.SequenceID,
				"start_at":    ext.StartAt,
				"confirmed":   ext.Confirmed,
				"result":      []any{[]any{"こんにちは", nil}},
			}
			out, err := msgpack.Marshal(res)
			if err != nil {
				h.recordErr(err)
				return
			}
			if err := conn.Write(ctx, websocket.MessageBinary, out); err != nil {
				return
			}
		}
	case pclient.ServiceProcessor:
		h.serveProcessor(ctx, conn)
	case pclient.ServiceSynthesizer:
		h.serveSynthesizer(ctx, conn)
	}
}

func (h *preemptiveWSHarness) serveProcessor(ctx context.Context, conn *websocket.Conn) {
	for {
		_, payload, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var root map[string]any
		if err := msgpack.Unmarshal(payload, &root); err != nil {
			h.recordErr(err)
			return
		}
		if kind, ok := root["control"].(string); ok {
			switch kind {
			case "commit":
				var commit protocol.PipelineCommitControl
				if err := msgpack.Unmarshal(payload, &commit); err != nil {
					h.recordErr(err)
					return
				}
				h.mu.Lock()
				h.procCommits = append(h.procCommits, commit)
				h.mu.Unlock()
			case "cancel":
				var cancel protocol.PipelineCancelControl
				if err := msgpack.Unmarshal(payload, &cancel); err != nil {
					h.recordErr(err)
					return
				}
				h.mu.Lock()
				h.procCancels = append(h.procCancels, cancel)
				h.mu.Unlock()
			}
			continue
		}
		var req protocol.ProcessorRequest
		if err := msgpack.Unmarshal(payload, &req); err != nil {
			h.recordErr(err)
			return
		}
		h.mu.Lock()
		h.procRequests = append(h.procRequests, req)
		shouldFail := h.failSpeculative && !req.Confirmed
		h.mu.Unlock()

		if shouldFail {
			failed := protocol.PipelineSpeculativeFailed{
				Control:   "speculative_failed",
				SessionID: req.SessionID,
				SpeechID:  req.RequestMessage.SpeechID,
				AttemptID: req.AttemptID,
				Reason:    "remote_error",
			}
			raw, err := msgpack.Marshal(failed)
			if err != nil {
				h.recordErr(err)
				return
			}
			if err := conn.Write(ctx, websocket.MessageBinary, raw); err != nil {
				return
			}
			continue
		}

		voice := "先行生成応答です。"
		if req.Confirmed {
			voice = "通常確定応答です。"
		}
		respMsg := protocol.ChatMessage{
			SpeechID:    req.RequestMessage.SpeechID,
			MessageID:   "resp-ws",
			MessageType: "system",
			SpeakerID:   "ai",
			SpeakerName: "AI",
			Message:     voice,
		}
		chunk := map[string]any{
			"attempt_id":       req.AttemptID,
			"session_id":       req.SessionID,
			"sequence_id":      req.SequenceID,
			"confirmed":        req.Confirmed,
			"history":          req.History,
			"request_message":  req.RequestMessage,
			"response_message": respMsg,
			"end_of_response":  false,
			"voice_text":       voice,
		}
		chunkRaw, err := msgpack.Marshal(chunk)
		if err != nil {
			h.recordErr(err)
			return
		}
		final := map[string]any{
			"attempt_id":       req.AttemptID,
			"session_id":       req.SessionID,
			"sequence_id":      req.SequenceID,
			"confirmed":        req.Confirmed,
			"history":          protocol.ChatHistory{Messages: append(cloneMessages(req.History.Messages), respMsg)},
			"request_message":  req.RequestMessage,
			"response_message": respMsg,
			"end_of_response":  true,
			"voice_text":       nil,
		}
		finalRaw, err := msgpack.Marshal(final)
		if err != nil {
			h.recordErr(err)
			return
		}
		h.mu.Lock()
		h.expectedSynth = append(h.expectedSynth, append([]byte(nil), chunkRaw...))
		h.mu.Unlock()
		if err := conn.Write(ctx, websocket.MessageBinary, chunkRaw); err != nil {
			return
		}
		if err := conn.Write(ctx, websocket.MessageBinary, finalRaw); err != nil {
			return
		}
	}
}

func (h *preemptiveWSHarness) serveSynthesizer(ctx context.Context, conn *websocket.Conn) {
	var requestID int64
	for {
		_, payload, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var root map[string]any
		if err := msgpack.Unmarshal(payload, &root); err == nil {
			if _, ok := root["control"]; ok {
				continue
			}
		}
		h.mu.Lock()
		h.synthReceived = append(h.synthReceived, append([]byte(nil), payload...))
		h.mu.Unlock()
		res, err := protocol.DecodeProcessorResult(payload)
		if err != nil {
			h.recordErr(err)
			return
		}
		requestID++
		initial := protocol.SynthesizerChunk{
			AttemptID: res.AttemptID,
			RequestID: requestID,
			SpeechID:  res.ResponseMessage.SpeechID,
			Message:   *res.VoiceText,
			MoraQueue: []protocol.SynthesizerMora{{Length: 0.1}},
			PCM:       make([]byte, 9600),
		}
		terminal := protocol.SynthesizerChunk{
			AttemptID:    res.AttemptID,
			RequestID:    requestID,
			SpeechID:     res.ResponseMessage.SpeechID,
			Sequence:     1,
			SampleOffset: 4800,
			Final:        true,
			PCM:          []byte{},
			MoraQueue:    []protocol.SynthesizerMora{},
		}
		rawInit, _ := msgpack.Marshal(initial)
		rawTerm, _ := msgpack.Marshal(terminal)
		if err := conn.Write(ctx, websocket.MessageBinary, rawInit); err != nil {
			return
		}
		if err := conn.Write(ctx, websocket.MessageBinary, rawTerm); err != nil {
			return
		}
	}
}

func newPreemptiveWSCoordinator(t *testing.T, resolver *fixtureResolver) *Coordinator {
	t.Helper()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	factory, err := pclient.NewSetFactory(pclient.SetFactoryOptions{
		Layout:   config.RecognizerLayout{},
		Resolver: resolver,
		Logger:   logger,
		Now:      func() time.Time { return time.Unix(1_700_000_000, 0) },
	})
	if err != nil {
		t.Fatalf("NewSetFactory() error = %v", err)
	}
	c, err := NewCoordinator(factory, logger)
	if err != nil {
		t.Fatalf("NewCoordinator() error = %v", err)
	}
	if err := c.ConfigurePreemptive(PreemptiveConfig{
		Enabled:       true,
		PauseDuration: 25 * time.Millisecond,
		SafetyTimeout: 2 * time.Second,
		Limiter:       NewPreemptiveLimiter(1, nil),
	}); err != nil {
		t.Fatalf("ConfigurePreemptive() error = %v", err)
	}
	return c
}

// TestFixtureWebSocketPreemptiveAdoptAndCommit は実WebSocketとMessagePack往復を通じて、
// 投機先行生成の保留、確定一致時のcommit制御送信、無改変Raw転送による即時音声合成を検証する。
func TestFixtureWebSocketPreemptiveAdoptAndCommit(t *testing.T) {
	harness, resolver := newPreemptiveWSHarness(t, false)
	defer harness.Close()
	c := newPreemptiveWSCoordinator(t, resolver)
	if err := c.Start(context.Background(), "ws-preempt-hit", "chat"); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	defer c.Close()

	harness.extFeed <- extractionForTest("ws-preempt-hit", 1, 1, false, pcmBytesForMS(200))
	userPartial := receive(t, c.TextResults())
	if userPartial.Value.Message != "こんにちは" {
		t.Fatalf("userPartial = %+v", userPartial)
	}

	// 休止待機後に投機要求が実WebSocketで送られ、応答が戻っても確定前には送出されない。
	waitFor(t, func() bool {
		harness.mu.Lock()
		defer harness.mu.Unlock()
		return len(harness.expectedSynth) == 1
	})
	select {
	case out := <-c.TextResults():
		t.Fatalf("speculative text leaked before confirm: %+v", out)
	case <-time.After(40 * time.Millisecond):
	}
	harness.mu.Lock()
	if len(harness.synthReceived) != 0 {
		harness.mu.Unlock()
		t.Fatalf("synthesizer received %d requests before confirm", len(harness.synthReceived))
	}
	harness.mu.Unlock()

	// 確定認識が一致すると、再生成せずcommit送信と保留出力・Raw転送が行われる。
	harness.extFeed <- extractionForTest("ws-preempt-hit", 1, 2, true, pcmBytesForMS(200))
	_ = receive(t, c.TextResults()) // 確定ユーザー発話
	assistant := receive(t, c.TextResults())
	if assistant.Value.Message != "先行生成応答です。" {
		t.Fatalf("assistant = %+v; want 先行生成応答です。", assistant)
	}
	voice := receiveSynthesis(t, c)
	if len(voice.Value.PCM) == 0 {
		t.Fatal("expected synthesized PCM chunk from adopted speculative response")
	}

	waitFor(t, func() bool {
		harness.mu.Lock()
		defer harness.mu.Unlock()
		return len(harness.procCommits) == 1 && len(harness.synthReceived) == 1
	})
	harness.mu.Lock()
	defer harness.mu.Unlock()
	if len(harness.procRequests) != 1 || harness.procRequests[0].Confirmed {
		t.Fatalf("procRequests = %+v; want exactly 1 speculative request", harness.procRequests)
	}
	if !bytes.Equal(harness.synthReceived[0], harness.expectedSynth[0]) {
		t.Fatal("synthesizer did not receive unmodified raw speculative processor bytes")
	}
	if len(harness.errs) > 0 {
		t.Fatalf("websocket harness errors: %v", harness.errs)
	}
}

// TestFixtureWebSocketPreemptiveSpeculativeFailedFallback は実WebSocket上のspeculative_failed通知で
// 接続と世代を維持したまま通常確定経路へフォールバックできることを検証する。
func TestFixtureWebSocketPreemptiveSpeculativeFailedFallback(t *testing.T) {
	harness, resolver := newPreemptiveWSHarness(t, true)
	defer harness.Close()
	c := newPreemptiveWSCoordinator(t, resolver)
	if err := c.Start(context.Background(), "ws-preempt-fail", "chat"); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	defer c.Close()

	harness.extFeed <- extractionForTest("ws-preempt-fail", 1, 1, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	waitFor(t, func() bool {
		harness.mu.Lock()
		defer harness.mu.Unlock()
		return len(harness.procRequests) == 1
	})
	// speculative_failed 受信後も世代1・接続1本のまま維持される。
	waitFor(t, func() bool {
		return c.preemptiveDiscarded.Load() == 1
	})
	if got := harness.states[pclient.ServiceProcessor].accepted.Load(); got != 1 {
		t.Fatalf("processor accepted count = %d; want 1 (connection must stay open)", got)
	}

	harness.extFeed <- extractionForTest("ws-preempt-fail", 1, 2, true, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	assistant := receive(t, c.TextResults())
	if assistant.Generation != 1 || assistant.Value.Message != "通常確定応答です。" {
		t.Fatalf("assistant = %+v; want gen=1 通常確定応答です。", assistant)
	}
	voice := receiveSynthesis(t, c)
	if voice.Generation != 1 || len(voice.Value.PCM) == 0 {
		t.Fatalf("voice = %+v; want gen=1 with PCM", voice)
	}
	harness.mu.Lock()
	defer harness.mu.Unlock()
	if len(harness.procRequests) != 2 || !harness.procRequests[1].Confirmed {
		t.Fatalf("procRequests = %+v; want speculative then confirmed", harness.procRequests)
	}
	if len(harness.errs) > 0 {
		t.Fatalf("websocket harness errors: %v", harness.errs)
	}
}
