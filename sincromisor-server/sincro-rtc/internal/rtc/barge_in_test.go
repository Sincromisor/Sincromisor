package rtc

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"

	outputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/output"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/synthdecode"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline"
	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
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
	if !strings.Contains(logLine, `"event":"barge_in_triggered"`) ||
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

type liveBargeInFactory struct {
	set *liveBargeInSet
}

func (f *liveBargeInFactory) Connect(context.Context, string, string, int64, int64) (pipeline.ClientSet, error) {
	return f.set, nil
}

type liveBargeInSet struct {
	extractor  *liveBargeInExtractor
	recognizer *liveBargeInRecognizer
	processor  *liveBargeInProcessor
	synth      *liveBargeInSynth
}

func newLiveBargeInSet() *liveBargeInSet {
	ext := &liveBargeInExtractor{results: make(chan protocol.ExtractorResult, 8)}
	rec := &liveBargeInRecognizer{results: make(chan protocol.RecognizerResult, 8)}
	proc := &liveBargeInProcessor{
		results: make(chan protocol.ProcessorResult, 8),
		cancels: make(chan protocol.PipelineCancelControl, 8),
	}
	synth := &liveBargeInSynth{
		results:      make(chan protocol.SynthesizerChunk, 8),
		cancels:      make(chan protocol.PipelineCancelControl, 8),
		loopAdvanced: make(chan struct{}),
	}
	return &liveBargeInSet{extractor: ext, recognizer: rec, processor: proc, synth: synth}
}

func (s *liveBargeInSet) Extractor() pipeline.ExtractorClient     { return s.extractor }
func (s *liveBargeInSet) Recognizer() pipeline.RecognizerClient   { return s.recognizer }
func (s *liveBargeInSet) Processor() pipeline.ProcessorClient     { return s.processor }
func (s *liveBargeInSet) Synthesizer() pipeline.SynthesizerClient { return s.synth }
func (s *liveBargeInSet) Activate(func(pclient.Event)) error      { return nil }
func (s *liveBargeInSet) Close() error                            { return nil }

type liveBargeInExtractor struct {
	results chan protocol.ExtractorResult
}

func (c *liveBargeInExtractor) SendPCM(context.Context, []byte) error { return nil }
func (c *liveBargeInExtractor) Results() <-chan protocol.ExtractorResult {
	return c.results
}
func (c *liveBargeInExtractor) Events() <-chan pclient.Event { return nil }

type liveBargeInRecognizer struct {
	results chan protocol.RecognizerResult
	mu      sync.Mutex
	tokens  map[int64]string
}

func (c *liveBargeInRecognizer) SendExtraction(_ context.Context, value protocol.ExtractorResult) error {
	c.mu.Lock()
	text := c.tokens[value.SequenceID]
	c.mu.Unlock()
	c.results <- protocol.RecognizerResult{
		SessionID:  value.SessionID,
		SpeechID:   value.SpeechID,
		SequenceID: value.SequenceID,
		StartAt:    value.StartAt,
		Confirmed:  value.Confirmed,
		Result:     []protocol.RecognitionToken{{Text: text}},
	}
	return nil
}
func (c *liveBargeInRecognizer) Results() <-chan protocol.RecognizerResult { return c.results }
func (c *liveBargeInRecognizer) Events() <-chan pclient.Event              { return nil }

type liveBargeInProcessor struct {
	results chan protocol.ProcessorResult
	cancels chan protocol.PipelineCancelControl
}

func (c *liveBargeInProcessor) SendRequest(_ context.Context, req protocol.ProcessorRequest) error {
	voice := "合成対象の応答です"
	msg := protocol.ChatMessage{
		SpeechID:    req.RequestMessage.SpeechID,
		MessageID:   "resp-inflight",
		MessageType: "system",
		SpeakerID:   "ai",
		SpeakerName: "AI",
		Message:     voice,
	}
	history := append(append([]protocol.ChatMessage(nil), req.History.Messages...), msg)
	c.results <- protocol.ProcessorResult{
		AttemptID:       req.AttemptID,
		SessionID:       req.SessionID,
		SequenceID:      req.SequenceID,
		Confirmed:       req.Confirmed,
		History:         protocol.ChatHistory{Messages: history},
		RequestMessage:  req.RequestMessage,
		ResponseMessage: msg,
		EndOfResponse:   true,
		VoiceText:       &voice,
		Raw:             []byte{0x81},
	}
	return nil
}
func (c *liveBargeInProcessor) SendCancel(_ context.Context, ctrl protocol.PipelineCancelControl) error {
	c.cancels <- ctrl
	return nil
}
func (c *liveBargeInProcessor) SendCommit(context.Context, protocol.PipelineCommitControl) error {
	return nil
}
func (c *liveBargeInProcessor) Results() <-chan protocol.ProcessorResult { return c.results }
func (c *liveBargeInProcessor) Events() <-chan pclient.Event             { return nil }

type liveBargeInSynth struct {
	results      chan protocol.SynthesizerChunk
	cancels      chan protocol.PipelineCancelControl
	calls        atomic.Int32
	loopAdvanced chan struct{}
}

func (c *liveBargeInSynth) SendResult(_ context.Context, value protocol.ProcessorResult) error {
	c.results <- protocol.SynthesizerChunk{
		AttemptID: value.AttemptID,
		RequestID: 1,
		SpeechID:  value.ResponseMessage.SpeechID,
		Sequence:  0,
		Final:     true,
		Message:   *value.VoiceText,
		MoraQueue: []protocol.SynthesizerMora{{Length: 0.1}},
		PCM:       make([]byte, 9600),
	}
	return nil
}
func (c *liveBargeInSynth) SendCancel(_ context.Context, ctrl protocol.PipelineCancelControl) error {
	c.cancels <- ctrl
	return nil
}
func (c *liveBargeInSynth) Results() <-chan protocol.SynthesizerChunk {
	// synthLoopがFinalチャンクのfinishSynthesisを完了して次ループ先頭へ進んだ時点を通知する。
	if c.calls.Add(1) == 2 {
		close(c.loopAdvanced)
	}
	return c.results
}
func (c *liveBargeInSynth) Events() <-chan pclient.Event { return nil }

type syncLogBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncLogBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncLogBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// TestSessionHandleBargeInDuringInFlightSynthWindow はPion非依存でSessionと実Coordinatorを直結し、
// NextSynth取得済み・EnqueueChunk前のin-flight窓で発火したBarge-inが取りこぼされず、
// 誤再生防止とAckSynthによるin-flight解放まで完結することを検証する。
func TestSessionHandleBargeInDuringInFlightSynthWindow(t *testing.T) {
	logs := &syncLogBuffer{}
	logger := slog.New(slog.NewJSONHandler(logs, nil))

	s, _ := newBackpressureSession(t)
	s.logger = logger
	set := newLiveBargeInSet()
	set.recognizer.tokens = map[int64]string{
		1: "最初の質問です",
		2: "ち",
		3: "ちょっと待って",
	}
	coordinator, err := pipeline.NewCoordinator(&liveBargeInFactory{set: set}, logger)
	if err != nil {
		t.Fatal(err)
	}
	bargeInDone := make(chan bool, 1)
	if err := coordinator.ConfigureBargeIn(
		pipeline.BargeInConfig{Enabled: true, MinSpeechMS: 200},
		func(event pipeline.BargeInEvent) bool {
			triggered := s.handleBargeIn(event)
			if event.TriggerSpeechID == 2 {
				bargeInDone <- triggered
			}
			return triggered
		},
	); err != nil {
		t.Fatal(err)
	}
	s.pipeline = coordinator

	textCh := newRecordingDataChannel()
	if err := s.dispatcher.AttachText(textCh); err != nil {
		t.Fatal(err)
	}
	if err := coordinator.Start(s.ctx, "barge-inflight", "chat"); err != nil {
		t.Fatal(err)
	}

	textLoopDone := make(chan struct{})
	go func() {
		defer close(textLoopDone)
		s.textOutputLoop()
	}()
	t.Cleanup(func() {
		s.cancel()
		_ = coordinator.Close()
		select {
		case <-textLoopDone:
		case <-time.After(time.Second):
			t.Error("textOutputLoop did not stop")
		}
	})

	// 1) 発話1を確定させ、最終合成チャンクをNextSynthで取り出した直後（EnqueueChunk前）のin-flight窓を作る。
	pcm200ms := make([]byte, 200*16*2)
	set.extractor.results <- protocol.ExtractorResult{
		SessionID: "barge-inflight", SpeechID: 1, SequenceID: 1, Confirmed: true,
		Voice: pcm200ms, VoiceDType: "int16", VoiceSamplingRate: 16000, VoiceSampleBytes: 2, VoiceChannels: 1,
	}
	inFlightChunk, ok := s.pipeline.NextSynth(s.ctx)
	if !ok {
		t.Fatal("NextSynth() returned ok=false")
	}
	// textOutputLoopが発話1の確定メッセージ2件（user + assistant）を処理し終えるまで待つ。
	for i := 0; i < 2; i++ {
		select {
		case <-textCh.sent:
		case <-time.After(time.Second):
			t.Fatalf("timed out waiting for speech 1 text output #%d", i+1)
		}
	}
	// synthLoopがFinal処理（finishSynthesisによるwork.known除去）を完了して次ループへ進むのを決定的に待つ。
	select {
	case <-set.synth.loopAdvanced:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for synthLoop to finish speech 1")
	}
	if got := s.output.Stats().QueuedSpeeches; got != 0 {
		t.Fatalf("unexpected queued speech before EnqueueChunk: %d", got)
	}
	if ids := s.pipeline.ActiveResponseSpeechIDs(2); len(ids) != 1 || ids[0] != 1 {
		t.Fatalf("expected speech 1 solely via inFlightSynth in ActiveResponseSpeechIDs, got %v", ids)
	}

	// 2) in-flight窓の最中に発話2（初回PRE_ROLL + 継続200ms・暫定2文字以上）で実CoordinatorからBarge-inを発火させる。
	set.extractor.results <- protocol.ExtractorResult{
		SessionID: "barge-inflight", SpeechID: 2, SequenceID: 2, Confirmed: false,
		Voice: pcm200ms, VoiceDType: "int16", VoiceSamplingRate: 16000, VoiceSampleBytes: 2, VoiceChannels: 1,
	}
	set.extractor.results <- protocol.ExtractorResult{
		SessionID: "barge-inflight", SpeechID: 2, SequenceID: 3, Confirmed: false,
		Voice: pcm200ms, VoiceDType: "int16", VoiceSamplingRate: 16000, VoiceSampleBytes: 2, VoiceChannels: 1,
	}

	// handleBargeIn完了（RegisterCancelとDispatchCancelの双方完了）を待ち合わせてから全状態を検証する。
	select {
	case triggered := <-bargeInDone:
		if !triggered {
			t.Fatal("handleBargeIn returned false during in-flight synth window")
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for handleBargeIn; logs=%s", logs.String())
	}
	if got := s.bargeInCount.Load(); got != 1 {
		t.Fatalf("bargeInCount = %d; want 1", got)
	}
	if !s.pipeline.IsCancelled(inFlightChunk.Generation, inFlightChunk.Value.SpeechID, inFlightChunk.Value.AttemptID) {
		t.Fatal("in-flight chunk speech 1 was not marked cancelled")
	}

	// text_chへspeech_cancelledが届くことを確認する（途中のuser暫定テキストは読み飛ばす）。
	var cancelledFound bool
	cancelDeadline := time.After(time.Second)
	for !cancelledFound {
		select {
		case raw := <-textCh.sent:
			var notice struct {
				Type     string `json:"type"`
				SpeechID int64  `json:"speech_id"`
				Reason   string `json:"reason"`
			}
			if err := json.Unmarshal([]byte(raw), &notice); err == nil && notice.Type == "speech_cancelled" {
				if notice.SpeechID != 1 || notice.Reason != "barge_in" {
					t.Fatalf("speech_cancelled = %+v; want speech_id=1 reason=barge_in", notice)
				}
				cancelledFound = true
			}
		case <-cancelDeadline:
			t.Fatalf("timed out waiting for speech_cancelled; logs=%s", logs.String())
		}
	}

	// 3) 取り出し済みだったin-flightチャンクをhandleSynthChunkOutputへ渡しても再生キューへ入らずAckSynthで解放される。
	if err := s.handleSynthChunkOutput(inFlightChunk); err != nil {
		t.Fatalf("handleSynthChunkOutput() error = %v", err)
	}
	if got := s.output.Stats().QueuedSpeeches; got != 0 {
		t.Fatalf("cancelled in-flight chunk was enqueued: QueuedSpeeches=%d", got)
	}
	if ids := s.pipeline.ActiveResponseSpeechIDs(3); len(ids) != 0 {
		t.Fatalf("inFlightSynth leaked after AckSynth: ActiveResponseSpeechIDs(3)=%v", ids)
	}
	if s.handleBargeIn(pipeline.BargeInEvent{TriggerSpeechID: 3, TriggerReason: "confirmed_transcript"}) {
		t.Fatal("handleBargeIn returned true after in-flight chunk was acked and cleared")
	}
	logOut := logs.String()
	if !strings.Contains(logOut, `"event":"barge_in_triggered"`) ||
		!strings.Contains(logOut, `"event":"utterance_cancel_requested"`) {
		t.Fatalf("expected barge_in_triggered and utterance_cancel_requested logs, got:\n%s", logOut)
	}
}
