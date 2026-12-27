package pipeline

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

func TestPreemptiveDisabledAndSincroDoNotTrigger(t *testing.T) {
	for _, tc := range []struct {
		name     string
		talkMode string
		enabled  bool
	}{
		{name: "disabled in chat mode", talkMode: "chat", enabled: false},
		{name: "enabled ignored in sincro mode", talkMode: "sincro", enabled: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			factory := &fakeFactory{t: t}
			c := newTestCoordinator(t, factory)
			if tc.enabled {
				if err := c.ConfigurePreemptive(PreemptiveConfig{
					Enabled:       true,
					PauseDuration: 20 * time.Millisecond,
					Limiter:       NewPreemptiveLimiter(1, nil),
				}); err != nil {
					t.Fatal(err)
				}
			}
			if err := c.Start(context.Background(), "preempt-off", tc.talkMode); err != nil {
				t.Fatal(err)
			}
			defer c.Close()

			set := factory.setAt(t, 0)
			requests := make(chan protocol.ProcessorRequest, 2)
			set.processor.onRequest = func(req protocol.ProcessorRequest) { requests <- req }

			set.extractor.results <- extractionForTest("preempt-off", 1, 1, false, pcmBytesForMS(200))
			_ = receive(t, c.TextResults())
			select {
			case req := <-requests:
				t.Fatalf("unexpected speculative request: %+v", req)
			case <-time.After(60 * time.Millisecond):
			}
		})
	}
}

func TestPreemptiveExactMatchAdoptsBufferedResponseAndCommits(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	factory := &fakeFactory{t: t}
	c, err := NewCoordinator(factory, logger)
	if err != nil {
		t.Fatal(err)
	}
	limiter := NewPreemptiveLimiter(1, nil)
	if err := c.ConfigurePreemptive(PreemptiveConfig{
		Enabled:       true,
		PauseDuration: 25 * time.Millisecond,
		SafetyTimeout: 2 * time.Second,
		Limiter:       limiter,
	}); err != nil {
		t.Fatal(err)
	}
	if err := c.Start(context.Background(), "preempt-hit", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()

	set := factory.setAt(t, 0)
	requests := make(chan protocol.ProcessorRequest, 4)
	commits := make(chan protocol.PipelineCommitControl, 2)
	synthesized := make(chan protocol.ProcessorResult, 4)
	set.processor.onRequest = func(req protocol.ProcessorRequest) { requests <- req }
	set.processor.onCommit = func(ctrl protocol.PipelineCommitControl) { commits <- ctrl }
	set.synth.onResult = func(res protocol.ProcessorResult) { synthesized <- res }

	// 暫定認識が到着し、休止待機後に投機的LLM要求（Confirmed=false）が先行発行される。
	set.extractor.results <- extractionForTest("preempt-hit", 1, 1, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())

	specReq := receive(t, requests)
	if specReq.Confirmed || specReq.AttemptID != 1 || specReq.RequestMessage.SpeechID != 1 {
		t.Fatalf("specReq = %+v; want confirmed=false attempt=1 speech=1", specReq)
	}

	// 投機応答を完了まで返す。確定前なのでtextOutにもSynthesizerにも送出されない。
	voice := "先行生成された応答です。"
	msg := protocol.ChatMessage{
		SpeechID: 1, MessageID: "resp-1", MessageType: "system",
		SpeakerID: "ai", SpeakerName: "AI", Message: voice,
	}
	set.processor.results <- protocol.ProcessorResult{
		AttemptID: specReq.AttemptID, SessionID: specReq.SessionID, SequenceID: specReq.SequenceID,
		Confirmed: false, History: specReq.History, RequestMessage: specReq.RequestMessage,
		ResponseMessage: msg, EndOfResponse: false, VoiceText: &voice, Raw: []byte{0x81},
	}
	set.processor.results <- protocol.ProcessorResult{
		AttemptID: specReq.AttemptID, SessionID: specReq.SessionID, SequenceID: specReq.SequenceID,
		Confirmed:      false,
		History:        protocol.ChatHistory{Messages: append(cloneMessages(specReq.History.Messages), msg)},
		RequestMessage: specReq.RequestMessage, ResponseMessage: msg,
		EndOfResponse: true, VoiceText: nil, Raw: []byte{0x82},
	}
	select {
	case out := <-c.TextResults():
		t.Fatalf("speculative output leaked before confirm: %+v", out)
	case synth := <-synthesized:
		t.Fatalf("speculative TTS leaked before confirm: %+v", synth)
	case <-time.After(40 * time.Millisecond):
	}

	// 確定認識が同一テキストで到着すると即採用され、commit送信と保留出力解放が行われる。
	set.extractor.results <- extractionForTest("preempt-hit", 1, 2, true, pcmBytesForMS(200))
	userConfirmed := receive(t, c.TextResults())
	if !userConfirmed.Confirmed || userConfirmed.Value.MessageType != "user" {
		t.Fatalf("userConfirmed = %+v", userConfirmed)
	}
	commitCtrl := receive(t, commits)
	if commitCtrl.Control != "commit" || commitCtrl.SpeechID != 1 || commitCtrl.AttemptID != 1 {
		t.Fatalf("commitCtrl = %+v", commitCtrl)
	}
	outFrag := receive(t, c.TextResults())
	outFinal := receive(t, c.TextResults())
	synthOut := receive(t, synthesized)
	if outFrag.Confirmed || !outFinal.Confirmed || outFinal.Value.Message != voice || synthOut.AttemptID != 1 {
		t.Fatalf("adopted outputs = frag:%+v final:%+v synth:%+v", outFrag, outFinal, synthOut)
	}

	// 新規の確定ProcessorRequestは重複発行されない。
	select {
	case extra := <-requests:
		t.Fatalf("unexpected duplicate request after adopt: %+v", extra)
	case <-time.After(40 * time.Millisecond):
	}

	// リースが完全に解放され、本文を含まない構造化ログが記録されていること。
	waitFor(t, func() bool {
		s, cf := limiter.Snapshot()
		return s == 0 && cf == 0
	})
	logs := logBuf.String()
	if !strings.Contains(logs, `"event":"preemptive_llm_started"`) ||
		!strings.Contains(logs, `"event":"preemptive_llm_adopted"`) ||
		strings.Contains(logs, voice) {
		t.Fatalf("unexpected logs: %s", logs)
	}
}

func TestPreemptiveSpeechContinuedAndMismatchFallbackWithoutReset(t *testing.T) {
	factory := &fakeFactory{t: t}
	c := newTestCoordinator(t, factory)
	limiter := NewPreemptiveLimiter(1, nil)
	if err := c.ConfigurePreemptive(PreemptiveConfig{
		Enabled:       true,
		PauseDuration: 25 * time.Millisecond,
		SafetyTimeout: 2 * time.Second,
		Limiter:       limiter,
	}); err != nil {
		t.Fatal(err)
	}
	if err := c.Start(context.Background(), "preempt-miss", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()

	set := factory.setAt(t, 0)
	requests := make(chan protocol.ProcessorRequest, 4)
	cancels := make(chan protocol.PipelineCancelControl, 4)
	set.processor.onRequest = func(req protocol.ProcessorRequest) { requests <- req }
	set.processor.onCancel = func(ctrl protocol.PipelineCancelControl) { cancels <- ctrl }

	tokens := map[int64]string{
		1: "きょうの",
		2: "きょうの天気",
		3: "今日の天気は", // 確定テキストが辞書補正等で変化
	}
	set.recognizer.onExtraction = func(value protocol.ExtractorResult) {
		set.recognizer.results <- protocol.RecognizerResult{
			SessionID: value.SessionID, SpeechID: value.SpeechID, SequenceID: value.SequenceID,
			StartAt: value.StartAt, Confirmed: value.Confirmed,
			Result: []protocol.RecognitionToken{{Text: tokens[value.SequenceID]}},
		}
	}

	// 1) 発話1の暫定で投機開始後、同じ発話の継続差分(!Confirmed)到着でspeech_continued破棄。
	set.extractor.results <- extractionForTest("preempt-miss", 1, 1, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	spec1 := receive(t, requests)
	if spec1.Confirmed {
		t.Fatalf("expected speculative request, got %+v", spec1)
	}
	set.extractor.results <- extractionForTest("preempt-miss", 1, 2, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	cancel1 := receive(t, cancels)
	if cancel1.AttemptID == nil || *cancel1.AttemptID != spec1.AttemptID || cancel1.Reason != "superseded" {
		t.Fatalf("cancel1 = %+v; want attempt=%d superseded", cancel1, spec1.AttemptID)
	}

	// 2) 発話1の確定到着で通常確定経路へフォールバックし、世代再初期化を起こさない。
	set.extractor.results <- extractionForTest("preempt-miss", 1, 3, true, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	confirmedReq := receive(t, requests)
	if !confirmedReq.Confirmed || confirmedReq.RequestMessage.Message != "今日の天気は" {
		t.Fatalf("confirmedReq = %+v", confirmedReq)
	}
	res := responseForCancelTest(confirmedReq)
	res.EndOfResponse = true
	res.History.Messages = append(cloneMessages(confirmedReq.History.Messages), res.ResponseMessage)
	set.processor.results <- res
	finalOut := receive(t, c.TextResults())
	if !finalOut.Confirmed || finalOut.Value.SpeechID != 1 {
		t.Fatalf("finalOut = %+v", finalOut)
	}
	if factory.count() != 1 {
		t.Fatalf("factory.count() = %d; want 1", factory.count())
	}

	// 3) 発話2でテキスト不一致による破棄→通常確定フォールバックを確認する。
	tokens[4] = "らいしゅう"
	tokens[5] = "来週の予定"
	set.extractor.results <- extractionForTest("preempt-miss", 2, 4, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	spec2 := receive(t, requests)
	if spec2.Confirmed {
		t.Fatalf("expected speculative request for speech 2, got %+v", spec2)
	}
	set.extractor.results <- extractionForTest("preempt-miss", 2, 5, true, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	cancel2 := receive(t, cancels)
	if cancel2.AttemptID == nil || *cancel2.AttemptID != spec2.AttemptID {
		t.Fatalf("cancel2 = %+v; want attempt=%d", cancel2, spec2.AttemptID)
	}
	confirmed2 := receive(t, requests)
	if !confirmed2.Confirmed || confirmed2.RequestMessage.Message != "来週の予定" {
		t.Fatalf("confirmed2 = %+v", confirmed2)
	}
	if factory.count() != 1 {
		t.Fatalf("factory.count() = %d; want 1", factory.count())
	}
}

func TestPreemptiveFailureTimeoutAndConcurrencyLimitFallbackSafely(t *testing.T) {
	limiter := NewPreemptiveLimiter(1, nil)

	// 2セッションで上限1のリミッターを共有し、同時超過時の自動スキップと通常継続を確認する。
	factoryA := &fakeFactory{t: t}
	factoryB := &fakeFactory{t: t}
	cA := newTestCoordinator(t, factoryA)
	cB := newTestCoordinator(t, factoryB)
	cfg := PreemptiveConfig{
		Enabled:       true,
		PauseDuration: 20 * time.Millisecond,
		SafetyTimeout: 80 * time.Millisecond,
		Limiter:       limiter,
	}
	if err := cA.ConfigurePreemptive(cfg); err != nil {
		t.Fatal(err)
	}
	if err := cB.ConfigurePreemptive(cfg); err != nil {
		t.Fatal(err)
	}
	if err := cA.Start(context.Background(), "sess-a", "chat"); err != nil {
		t.Fatal(err)
	}
	defer cA.Close()
	if err := cB.Start(context.Background(), "sess-b", "chat"); err != nil {
		t.Fatal(err)
	}
	defer cB.Close()

	setA := factoryA.setAt(t, 0)
	setB := factoryB.setAt(t, 0)
	reqA := make(chan protocol.ProcessorRequest, 4)
	reqB := make(chan protocol.ProcessorRequest, 4)
	cancelA := make(chan protocol.PipelineCancelControl, 4)
	setA.processor.onRequest = func(r protocol.ProcessorRequest) { reqA <- r }
	setB.processor.onRequest = func(r protocol.ProcessorRequest) { reqB <- r }
	setA.processor.onCancel = func(ctrl protocol.PipelineCancelControl) { cancelA <- ctrl }

	// A が投機1枠を占有する。
	setA.extractor.results <- extractionForTest("sess-a", 1, 1, false, pcmBytesForMS(200))
	_ = receive(t, cA.TextResults())
	specA := receive(t, reqA)
	if specA.Confirmed {
		t.Fatalf("specA = %+v", specA)
	}

	// B は上限超過で投機スキップされるが、確定認識では通常通り応答できる。
	setB.extractor.results <- extractionForTest("sess-b", 1, 1, false, pcmBytesForMS(200))
	_ = receive(t, cB.TextResults())
	select {
	case unexpected := <-reqB:
		t.Fatalf("session B should skip speculative when limit reached: %+v", unexpected)
	case <-time.After(50 * time.Millisecond):
	}

	// A の投機が安全タイムアウト(80ms)で自動破棄され、世代再初期化せずキャンセルが送られる。
	timeoutCancel := receive(t, cancelA)
	if timeoutCancel.AttemptID == nil || *timeoutCancel.AttemptID != specA.AttemptID {
		t.Fatalf("timeoutCancel = %+v", timeoutCancel)
	}
	if factoryA.count() != 1 {
		t.Fatalf("factoryA.count() = %d; want 1 after timeout", factoryA.count())
	}
	// タイムアウトした発話1の確定認識が通常経路へフォールバックして完了する。
	setA.extractor.results <- extractionForTest("sess-a", 1, 2, true, pcmBytesForMS(200))
	_ = receive(t, cA.TextResults())
	confirmedA1 := receive(t, reqA)
	if !confirmedA1.Confirmed || confirmedA1.RequestMessage.SpeechID != 1 {
		t.Fatalf("confirmedA1 = %+v", confirmedA1)
	}
	msgA1 := protocol.ChatMessage{
		SpeechID: 1, MessageID: "resp-a1", MessageType: "system",
		SpeakerID: "ai", SpeakerName: "AI", Message: "通常応答1",
	}
	setA.processor.results <- protocol.ProcessorResult{
		AttemptID: confirmedA1.AttemptID, SessionID: "sess-a", SequenceID: confirmedA1.SequenceID,
		Confirmed:      true,
		History:        protocol.ChatHistory{Messages: append(cloneMessages(confirmedA1.History.Messages), msgA1)},
		RequestMessage: confirmedA1.RequestMessage, ResponseMessage: msgA1,
		EndOfResponse: true, Raw: []byte{0x81},
	}
	_ = receive(t, cA.TextResults())
	waitFor(t, func() bool {
		_, conf := limiter.Snapshot()
		return conf == 0
	})

	// A で発話2の投機が SpeculativeFailed を返しても世代再初期化せず確定で通常フォールバックする。
	setA.extractor.results <- extractionForTest("sess-a", 2, 3, false, pcmBytesForMS(200))
	_ = receive(t, cA.TextResults())
	specA2 := receive(t, reqA)
	setA.processor.results <- protocol.ProcessorResult{
		AttemptID: specA2.AttemptID, SessionID: "sess-a",
		ResponseMessage:   protocol.ChatMessage{SpeechID: 2},
		SpeculativeFailed: true, FailureReason: "timeout",
	}
	waitFor(t, func() bool {
		s, _ := limiter.Snapshot()
		return s == 0
	})
	setA.extractor.results <- extractionForTest("sess-a", 2, 4, true, pcmBytesForMS(200))
	_ = receive(t, cA.TextResults())
	confirmedA2 := receive(t, reqA)
	if !confirmedA2.Confirmed || confirmedA2.RequestMessage.SpeechID != 2 || factoryA.count() != 1 {
		t.Fatalf("confirmedA2 = %+v factoryA.count=%d", confirmedA2, factoryA.count())
	}
}

func TestPreemptiveCompletedUnadoptedTimeoutAndDirectCancelLogDiscard(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	factory := &fakeFactory{t: t}
	c, err := NewCoordinator(factory, logger)
	if err != nil {
		t.Fatal(err)
	}
	limiter := NewPreemptiveLimiter(1, nil)
	if err := c.ConfigurePreemptive(PreemptiveConfig{
		Enabled:       true,
		PauseDuration: 20 * time.Millisecond,
		SafetyTimeout: 70 * time.Millisecond,
		Limiter:       limiter,
	}); err != nil {
		t.Fatal(err)
	}
	if err := c.Start(context.Background(), "preempt-timeout-cancel", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()

	set := factory.setAt(t, 0)
	requests := make(chan protocol.ProcessorRequest, 4)
	cancels := make(chan protocol.PipelineCancelControl, 4)
	set.processor.onRequest = func(req protocol.ProcessorRequest) { requests <- req }
	set.processor.onCancel = func(ctrl protocol.PipelineCancelControl) { cancels <- ctrl }

	// 1) 投機応答が完了済みでも確定認識が来ないまま安全タイムアウトすると破棄・スロット解放される。
	set.extractor.results <- extractionForTest("preempt-timeout-cancel", 1, 1, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	spec1 := receive(t, requests)
	msg1 := protocol.ChatMessage{
		SpeechID: 1, MessageID: "resp-1", MessageType: "system",
		SpeakerID: "ai", SpeakerName: "AI", Message: "完了済み投機応答",
	}
	set.processor.results <- protocol.ProcessorResult{
		AttemptID: spec1.AttemptID, SessionID: spec1.SessionID, SequenceID: spec1.SequenceID,
		Confirmed:      false,
		History:        protocol.ChatHistory{Messages: append(cloneMessages(spec1.History.Messages), msg1)},
		RequestMessage: spec1.RequestMessage, ResponseMessage: msg1,
		EndOfResponse: true, Raw: []byte{0x81},
	}
	timeoutCancel := receive(t, cancels)
	if timeoutCancel.AttemptID == nil || *timeoutCancel.AttemptID != spec1.AttemptID {
		t.Fatalf("timeoutCancel = %+v; want attempt=%d", timeoutCancel, spec1.AttemptID)
	}
	waitFor(t, func() bool {
		s, _ := limiter.Snapshot()
		return s == 0
	})
	// 発話1を確定して完了させてから発話2へ進む。
	set.extractor.results <- extractionForTest("preempt-timeout-cancel", 1, 2, true, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	confirmed1 := receive(t, requests)
	set.processor.results <- protocol.ProcessorResult{
		AttemptID: confirmed1.AttemptID, SessionID: confirmed1.SessionID, SequenceID: confirmed1.SequenceID,
		Confirmed:      true,
		History:        protocol.ChatHistory{Messages: append(cloneMessages(confirmed1.History.Messages), msg1)},
		RequestMessage: confirmed1.RequestMessage, ResponseMessage: msg1,
		EndOfResponse: true, Raw: []byte{0x82},
	}
	_ = receive(t, c.TextResults())
	waitFor(t, func() bool {
		_, conf := limiter.Snapshot()
		return conf == 0
	})

	// 2) 未採用投機を CancelUtterance(..., "barge_in") で直接キャンセルすると破棄ログとスロット解放が走る。
	set.extractor.results <- extractionForTest("preempt-timeout-cancel", 2, 3, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	spec2 := receive(t, requests)
	if err := c.CancelUtterance(2, nil, "barge_in"); err != nil {
		t.Fatalf("CancelUtterance() error = %v", err)
	}
	bargeCancel := receive(t, cancels)
	if bargeCancel.SpeechID != 2 || bargeCancel.Reason != "barge_in" {
		t.Fatalf("bargeCancel = %+v", bargeCancel)
	}
	waitFor(t, func() bool {
		s, _ := limiter.Snapshot()
		return s == 0
	})
	_ = spec2

	logs := logBuf.String()
	if !strings.Contains(logs, `"event":"preemptive_llm_discarded"`) ||
		!strings.Contains(logs, `"reason":"timeout"`) ||
		!strings.Contains(logs, `"reason":"barge_in"`) {
		t.Fatalf("expected timeout and barge_in preemptive_llm_discarded logs, got:\n%s", logs)
	}
}

func TestPreemptiveDirectCancelNormalizesDiscardReason(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	factory := &fakeFactory{t: t}
	c, err := NewCoordinator(factory, logger)
	if err != nil {
		t.Fatal(err)
	}
	limiter := NewPreemptiveLimiter(1, nil)
	if err := c.ConfigurePreemptive(PreemptiveConfig{
		Enabled:       true,
		PauseDuration: 20 * time.Millisecond,
		SafetyTimeout: 2 * time.Second,
		Limiter:       limiter,
	}); err != nil {
		t.Fatal(err)
	}
	if err := c.Start(context.Background(), "preempt-reason-norm", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()

	set := factory.setAt(t, 0)
	requests := make(chan protocol.ProcessorRequest, 2)
	cancels := make(chan protocol.PipelineCancelControl, 2)
	set.processor.onRequest = func(req protocol.ProcessorRequest) { requests <- req }
	set.processor.onCancel = func(ctrl protocol.PipelineCancelControl) { cancels <- ctrl }

	// 未採用投機を logging.md の固定語彙外理由（client_cancel）で直接取消すると failed へ正規化される。
	set.extractor.results <- extractionForTest("preempt-reason-norm", 1, 1, false, pcmBytesForMS(200))
	_ = receive(t, c.TextResults())
	_ = receive(t, requests)

	if err := c.CancelUtterance(1, nil, "client_cancel"); err != nil {
		t.Fatalf("CancelUtterance() error = %v", err)
	}
	ctrl := receive(t, cancels)
	if ctrl.Reason != "client_cancel" {
		t.Fatalf("cancel control reason = %q; want client_cancel", ctrl.Reason)
	}
	waitFor(t, func() bool {
		s, _ := limiter.Snapshot()
		return s == 0
	})

	logs := logBuf.String()
	if !strings.Contains(logs, `"event":"preemptive_llm_discarded"`) || !strings.Contains(logs, `"reason":"failed"`) {
		t.Fatalf("expected normalized reason=failed in preemptive_llm_discarded log, got:\n%s", logs)
	}
	for _, line := range strings.Split(logs, "\n") {
		if strings.Contains(line, `"event":"preemptive_llm_discarded"`) && strings.Contains(line, `"reason":"client_cancel"`) {
			t.Fatalf("unnormalized discard reason leaked into log: %s", line)
		}
	}

	// logging.md の既知6語彙は保持し、語彙外はすべて failed へ正規化されることをテーブル検証する。
	for _, tc := range []struct {
		in   string
		want string
	}{
		{in: "speech_continued", want: "speech_continued"},
		{in: "text_mismatch", want: "text_mismatch"},
		{in: "failed", want: "failed"},
		{in: "timeout", want: "timeout"},
		{in: "barge_in", want: "barge_in"},
		{in: "reset", want: "reset"},
		{in: "client_cancel", want: "failed"},
		{in: "superseded", want: "failed"},
		{in: "", want: "failed"},
	} {
		if got := normalizePreemptiveDiscardReason(tc.in); got != tc.want {
			t.Fatalf("normalizePreemptiveDiscardReason(%q) = %q; want %q", tc.in, got, tc.want)
		}
	}
}
