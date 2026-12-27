package rtc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"testing"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// firstAudioStopHandler は初回送出を観測した時点で試験の送信時計を停止する。
type firstAudioStopHandler struct {
	slog.Handler
	cancel context.CancelFunc
}

func (h firstAudioStopHandler) Handle(ctx context.Context, record slog.Record) error {
	err := h.Handler.Handle(ctx, record)
	if record.Message == "outbound_first_audio_sent" {
		h.cancel()
	}
	return err
}

func TestSessionFirstAudioGeneration(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var logs bytes.Buffer
	logger := slog.New(firstAudioStopHandler{Handler: slog.NewJSONHandler(&logs, nil), cancel: cancel})
	s, err := newSession(sessionBuildParams{
		id: "first-audio-session", talkMode: "echo", synthDecoder: testSynthDecoder(t),
		inputObserver: testInputObserver(), clock: SystemClock{}, logger: logger, onClosed: func(string) {},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close("test"); <-s.done })
	for generation := uint64(1); generation <= 2; generation++ {
		accepted, err := s.applyGeneration(generation, func() error {
			chunk := protocol.SynthesizerChunk{AttemptID: 1, RequestID: 1, SpeechID: int64(generation), PCM: make([]byte, 1920), MoraQueue: []protocol.SynthesizerMora{}, Message: "private"}
			if err := s.output.EnqueueChunk(chunk); err != nil {
				return err
			}
			chunk.Sequence = 1
			chunk.SampleOffset = 960
			chunk.PCM = []byte{}
			chunk.Message = ""
			chunk.Final = true
			return s.output.EnqueueChunk(chunk)
		})
		if !accepted || err != nil {
			t.Fatalf("generation %d: %v, %v", generation, accepted, err)
		}
	}
	if err := s.output.Run(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("Run: %v", err)
	}
	count := 0
	for _, line := range bytes.Split(bytes.TrimSpace(logs.Bytes()), []byte("\n")) {
		var event map[string]any
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatal(err)
		}
		if event["event"] != "outbound_first_audio_sent" {
			continue
		}
		count++
		if event["session_id"] != "first-audio-session" || event["generation"] != float64(2) || event["speech_id"] != float64(2) || event["request_id"] != float64(1) || len(event) != 11 {
			t.Fatal(event)
		}
	}
	if count != 1 {
		t.Fatalf("first audio events = %d", count)
	}
}
