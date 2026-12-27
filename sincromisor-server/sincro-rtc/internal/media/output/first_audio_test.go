package output

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"reflect"
	"testing"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/synthdecode"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

func firstAudioProcessor(t *testing.T) (*Processor, *fakeOutputClock, *bytes.Buffer) {
	t.Helper()
	clock := newFakeOutputClock()
	logs := new(bytes.Buffer)
	p, err := newProcessorWithHooks(&fakeOutputEncoder{}, newFakeOutputTrack(), nil,
		slog.New(slog.NewJSONHandler(logs, nil)), clock, 0)
	if err != nil {
		t.Fatal(err)
	}
	p.SetSessionID("session")
	p.SetGeneration(3)
	return p, clock, logs
}

func firstAudioEvents(t *testing.T, logs *bytes.Buffer) []map[string]any {
	t.Helper()
	var events []map[string]any
	for _, line := range bytes.Split(bytes.TrimSpace(logs.Bytes()), []byte("\n")) {
		if len(line) == 0 {
			continue
		}
		var event map[string]any
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatal(err)
		}
		if event["event"] == "outbound_first_audio_sent" {
			delete(event, "time")
			delete(event, "level")
			delete(event, "msg")
			events = append(events, event)
		}
	}
	return events
}

func writeAudioFrame(t *testing.T, p *Processor) {
	t.Helper()
	if err := p.writeFrame(); err != nil {
		t.Fatal(err)
	}
}

func TestFirstAudioTiming(t *testing.T) {
	p, clock, logs := firstAudioProcessor(t)
	pcm := constantPCM(4800, 123)
	for i := range 3 {
		chunk := streamChunk(1, 7, int64(i), i*4800, pcm)
		if i == 0 {
			chunk.Message = "private message"
			text := "private mora"
			chunk.MoraQueue = []protocol.SynthesizerMora{{Text: &text, Length: .1}}
		}
		enqueueChunk(t, p, chunk)
		if i < 2 {
			writeAudioFrame(t, p)
			clock.now = clock.now.Add(100 * time.Millisecond)
		}
	}
	if events := firstAudioEvents(t, logs); len(events) != 0 {
		t.Fatal(events)
	}
	clock.now = clock.now.Add(25 * time.Millisecond)
	writeAudioFrame(t, p)
	writeAudioFrame(t, p)
	want := []map[string]any{{
		"event": "outbound_first_audio_sent", "session_id": "session", "speech_id": float64(7),
		"request_id": float64(1), "generation": float64(3), "buffer_ready_ms": float64(200),
		"queue_wait_ms": float64(0), "first_rtp_ms": float64(225),
	}}
	if got := firstAudioEvents(t, logs); !reflect.DeepEqual(got, want) {
		t.Fatalf("events = %#v, want %#v", got, want)
	}
}

func TestFirstAudioShortAndQueued(t *testing.T) {
	p, clock, logs := firstAudioProcessor(t)
	for id := int64(1); id <= 2; id++ {
		enqueueChunk(t, p, streamChunk(id, id, 0, 0, constantPCM(960, 123)))
		clock.now = clock.now.Add(10 * time.Millisecond)
		enqueueChunk(t, p, streamEnd(id, id, 1, 960))
	}
	clock.now = clock.now.Add(30 * time.Millisecond)
	writeAudioFrame(t, p)
	clock.now = clock.now.Add(20 * time.Millisecond)
	writeAudioFrame(t, p)
	writeAudioFrame(t, p)
	events := firstAudioEvents(t, logs)
	if len(events) != 2 {
		t.Fatal(events)
	}
	for i, want := range []struct{ queue, rtp float64 }{{0, 50}, {40, 60}} {
		if events[i]["buffer_ready_ms"] != float64(10) || events[i]["queue_wait_ms"] != want.queue || events[i]["first_rtp_ms"] != want.rtp {
			t.Fatal(events)
		}
	}
}

func TestFirstAudioExcluded(t *testing.T) {
	for _, name := range []string{"silence", "echo", "completed", "purge", "abort", "close", "track", "encode", "telop", "empty terminal"} {
		t.Run(name, func(t *testing.T) {
			p, _, logs := firstAudioProcessor(t)
			switch name {
			case "silence":
			case "echo":
				if err := p.EnqueueEchoPCM(constantPCM(960, 123)); err != nil {
					t.Fatal(err)
				}
			case "completed":
				if err := p.Enqueue("private", synthdecode.DecodedSpeech{SpeechID: 1, PCM: constantPCM(960, 123)}); err != nil {
					t.Fatal(err)
				}
			default:
				chunk := streamChunk(1, 1, 0, 0, constantPCM(960, 123))
				text := "private"
				chunk.MoraQueue = []protocol.SynthesizerMora{{Text: &text, Length: .02}}
				enqueueChunk(t, p, chunk)
				if name == "empty terminal" {
					// 遅延中止でPCMが空になった要求の終端を受理する。
					p.abortCurrentSpeech(time.Second)
				}
				enqueueChunk(t, p, streamEnd(1, 1, 1, 960))
			}
			failure := errors.New("injected failure")
			switch name {
			case "purge":
				p.Purge()
			case "abort":
				p.abortCurrentSpeech(time.Second)
			case "close":
				if err := p.Close(); err != nil {
					t.Fatal(err)
				}
			case "track":
				p.track.(*fakeOutputTrack).err = failure
			case "encode":
				p.encoder.(*fakeOutputEncoder).err = failure
			case "telop":
				p.telop = func(TelopPayload) error { return failure }
			}
			err := p.writeFrame()
			switch name {
			case "close":
				if !errors.Is(err, ErrOutputClosed) {
					t.Fatal(err)
				}
			case "track", "encode", "telop":
				if !errors.Is(err, failure) {
					t.Fatal(err)
				}
			default:
				if err != nil {
					t.Fatal(err)
				}
			}
			if got := firstAudioEvents(t, logs); len(got) != 0 {
				t.Fatal(got)
			}
		})
	}
}

func TestFirstAudioAfterPredecessorAbort(t *testing.T) {
	p, clock, logs := firstAudioProcessor(t)
	for id := int64(1); id <= 2; id++ {
		enqueueChunk(t, p, streamChunk(id, id, 0, 0, constantPCM(960, 123)))
		enqueueChunk(t, p, streamEnd(id, id, 1, 960))
	}
	clock.now = clock.now.Add(300 * time.Millisecond)
	p.abortCurrentSpeech(300 * time.Millisecond)
	clock.now = clock.now.Add(20 * time.Millisecond)
	writeAudioFrame(t, p)
	events := firstAudioEvents(t, logs)
	if len(events) != 1 || events[0]["request_id"] != float64(2) ||
		events[0]["queue_wait_ms"] != float64(300) || events[0]["first_rtp_ms"] != float64(320) {
		t.Fatal(events)
	}
}

func TestFirstAudioTerminalAfterPCMDrainDoesNotRepeat(t *testing.T) {
	p, _, logs := firstAudioProcessor(t)
	enqueueChunk(t, p, streamChunk(1, 7, 0, 0, constantPCM(StreamBufferSamples, 123)))
	for range StreamBufferSamples / frameSamples {
		writeAudioFrame(t, p)
	}
	enqueueChunk(t, p, streamEnd(1, 7, 1, StreamBufferSamples))
	// トラックの試験用チャネルは16件まで保持できる。
	writeAudioFrame(t, p)
	if events := firstAudioEvents(t, logs); len(events) != 1 {
		t.Fatal(events)
	}
}

func TestCancelBeforeFirstRTPDoesNotRecordFirstAudio(t *testing.T) {
	p, _, logs := firstAudioProcessor(t)
	enqueueChunk(t, p, streamChunk(1, 7, 0, 0, constantPCM(StreamBufferSamples, 123)))
	if err := p.EnqueueChunk(streamChunk(1, 7, 1, StreamBufferSamples, constantPCM(960, 123))); !errors.Is(err, ErrSpeechQueueFull) {
		t.Fatalf("wanted backpressure, got %v", err)
	}
	p.CancelUtterance(7, nil)
	writeAudioFrame(t, p)
	if events := firstAudioEvents(t, logs); len(events) != 0 {
		t.Fatal(events)
	}
	enqueueChunk(t, p, streamChunk(3, 8, 0, 0, constantPCM(960, 123)))
	enqueueChunk(t, p, streamEnd(3, 8, 1, 960))
	writeAudioFrame(t, p)
	if events := firstAudioEvents(t, logs); len(events) != 1 || events[0]["speech_id"] != float64(8) {
		t.Fatal(events)
	}
}
