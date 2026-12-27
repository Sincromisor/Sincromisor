package rtc

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"

	"github.com/pion/webrtc/v4"

	outputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/output"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/synthdecode"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline"
)

type recordingDataChannel struct {
	sent chan string
}

func newRecordingDataChannel() *recordingDataChannel {
	return &recordingDataChannel{sent: make(chan string, 16)}
}

func (c *recordingDataChannel) SendText(payload string) error {
	c.sent <- payload
	return nil
}
func (c *recordingDataChannel) BufferedAmount() uint64               { return 0 }
func (c *recordingDataChannel) SetBufferedAmountLowThreshold(uint64) {}
func (c *recordingDataChannel) OnBufferedAmountLow(func())           {}
func (c *recordingDataChannel) OnClose(func())                       {}
func (c *recordingDataChannel) ReadyState() webrtc.DataChannelState {
	return webrtc.DataChannelStateOpen
}

func TestSessionHandleBargeInStopsPlaybackNotifiesFrontendAndLogs(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logs, nil))

	s, _ := newBackpressureSession(t)
	s.logger = logger
	coordinator, err := pipeline.NewCoordinator(blockingPipelineFactory{}, logger)
	if err != nil {
		t.Fatal(err)
	}
	s.pipeline = coordinator
	t.Cleanup(func() { _ = coordinator.Close() })

	textCh := newRecordingDataChannel()
	if err := s.dispatcher.AttachText(textCh); err != nil {
		t.Fatal(err)
	}

	// アクティブな応答がない状態でのBarge-in通知は無操作とし、ログも通知も出さない。
	s.handleBargeIn(pipeline.BargeInEvent{TriggerSpeechID: 1, TriggerReason: "partial_transcript"})
	if s.bargeInCount.Load() != 0 || logs.Len() != 0 {
		t.Fatalf("idle barge-in unexpectedly triggered: count=%d logs=%q", s.bargeInCount.Load(), logs.String())
	}

	// 発話1の再生PCMをキューへ入れ、未送信テロップも積んだ状態で発話2のBarge-inを起こす。
	if err := s.output.Enqueue("読み上げ中の応答", synthdecode.DecodedSpeech{
		SpeechID: 1,
		PCM:      make([]int16, outputmedia.SampleRate/2),
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.dispatcher.EnqueueTelop(outputmedia.TelopPayload{
		SpeechID: 1, Text: "あ", Vowel: "a", Length: 0.1, NewText: true,
	}); err != nil {
		t.Fatal(err)
	}

	s.handleBargeIn(pipeline.BargeInEvent{TriggerSpeechID: 2, TriggerReason: "partial_transcript"})

	if got := s.output.Stats().QueuedSpeeches; got != 0 {
		t.Fatalf("QueuedSpeeches after barge-in = %d; want 0", got)
	}
	if got := s.dispatcher.Stats().TelopQueued; got != 0 {
		t.Fatalf("TelopQueued after barge-in = %d; want 0", got)
	}
	if got := s.bargeInCount.Load(); got != 1 {
		t.Fatalf("bargeInCount = %d; want 1", got)
	}

	raw := <-textCh.sent
	var notice struct {
		Type     string `json:"type"`
		SpeechID int64  `json:"speech_id"`
		Reason   string `json:"reason"`
	}
	if err := json.Unmarshal([]byte(raw), &notice); err != nil {
		t.Fatalf("unmarshal speech_cancelled: %v", err)
	}
	if notice.Type != "speech_cancelled" || notice.SpeechID != 1 || notice.Reason != "barge_in" {
		t.Fatalf("speech_cancelled notice = %+v; want speech_id=1 reason=barge_in", notice)
	}

	logLine := logs.String()
	if !strings.Contains(logLine, `"msg":"barge_in_triggered"`) ||
		!strings.Contains(logLine, `"trigger_speech_id":2`) ||
		!strings.Contains(logLine, `"reason":"partial_transcript"`) ||
		!strings.Contains(logLine, `"count":1`) {
		t.Fatalf("unexpected barge-in log: %s", logLine)
	}
	if strings.Contains(logLine, "読み上げ中の応答") {
		t.Fatalf("barge-in log must not contain speech text: %s", logLine)
	}
}

func TestSessionHandleBargeInRapidInterruptsRecoverCleanly(t *testing.T) {
	s, _ := newBackpressureSession(t)
	s.logger = testLogger()
	coordinator, err := pipeline.NewCoordinator(blockingPipelineFactory{}, testLogger())
	if err != nil {
		t.Fatal(err)
	}
	s.pipeline = coordinator
	t.Cleanup(func() { _ = coordinator.Close() })

	textCh := newRecordingDataChannel()
	if err := s.dispatcher.AttachText(textCh); err != nil {
		t.Fatal(err)
	}

	// 短時間に3回連続で再生中割り込みを発生させ、4回目で通常の再生キューを維持できることを確認する。
	for id := int64(1); id <= 3; id++ {
		if err := s.output.Enqueue("応答", synthdecode.DecodedSpeech{
			SpeechID: id,
			PCM:      make([]int16, outputmedia.SampleRate/4),
		}); err != nil {
			t.Fatal(err)
		}
		if !s.handleBargeIn(pipeline.BargeInEvent{TriggerSpeechID: id + 1, TriggerReason: "confirmed_transcript"}) {
			t.Fatalf("handleBargeIn for trigger %d returned false; want true", id+1)
		}
		raw := <-textCh.sent
		var notice struct {
			Type     string `json:"type"`
			SpeechID int64  `json:"speech_id"`
		}
		if err := json.Unmarshal([]byte(raw), &notice); err != nil {
			t.Fatalf("unmarshal speech_cancelled: %v", err)
		}
		if notice.Type != "speech_cancelled" || notice.SpeechID != id {
			t.Fatalf("notice = %+v; want speech_id=%d", notice, id)
		}
	}

	// 連続割り込み後も後続発話4を正常に再生キューへ投入でき、セッションは健全に継続する。
	if err := s.output.Enqueue("回復後の応答", synthdecode.DecodedSpeech{
		SpeechID: 4,
		PCM:      make([]int16, outputmedia.SampleRate/4),
	}); err != nil {
		t.Fatal(err)
	}
	if got := s.output.Stats().QueuedSpeeches; got != 1 {
		t.Fatalf("QueuedSpeeches after recovery = %d; want 1", got)
	}
	if got := s.bargeInCount.Load(); got != 3 {
		t.Fatalf("bargeInCount = %d; want 3", got)
	}
}
