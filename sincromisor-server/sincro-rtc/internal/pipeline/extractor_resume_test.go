package pipeline

import (
	"context"
	"errors"
	"math"
	"sync/atomic"
	"testing"

	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
)

// 採番の起点を観測し、接続失敗を1回だけ返す。下流への送信には既存の代役を使う。
type resumeFactory struct {
	*fakeFactory
	starts   chan testExtractionIdentity
	failNext atomic.Bool
}

func (f *resumeFactory) Connect(ctx context.Context, sessionID, mode string, startSpeechID, sequenceOffset int64) (ClientSet, error) {
	f.starts <- testExtractionIdentity{speechID: startSpeechID, sequenceID: sequenceOffset}
	if f.failNext.Swap(false) {
		return nil, errors.New("injected connect failure")
	}
	return f.fakeFactory.Connect(ctx, sessionID, mode, startSpeechID, sequenceOffset)
}

func TestExtractorConnectionResumesAcceptedNumbers(t *testing.T) {
	factory := &resumeFactory{
		fakeFactory: &fakeFactory{t: t}, starts: make(chan testExtractionIdentity, 8),
	}
	c := newTestCoordinator(t, factory)
	factory.failNext.Store(true)
	if err := c.Start(context.Background(), "resume", "chat"); err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	checkStarts := func(want testExtractionIdentity, count int) {
		t.Helper()
		for range count {
			if got := receive(t, factory.starts); got != want {
				t.Fatalf("start = %+v, want %+v", got, want)
			}
		}
	}
	checkStarts(testExtractionIdentity{}, 2)

	// 抽出前の再初期化でも起点を消費しない。
	factory.setAt(t, 0).emit(pclient.Event{Service: pclient.ServiceRecognizer, Kind: pclient.EventRemoteClose})
	waitForGeneration(t, c, 2)
	checkStarts(testExtractionIdentity{}, 1)

	// 受理した暫定発話は旧世代で終了する。新接続では次の発話IDを渡す。
	factory.setAt(t, 1).extractor.results <- extractionForTest("resume", 0, 3, false, []byte{1, 0})
	if output := receive(t, c.TextResults()); output.Generation != 2 || output.Value.SpeechID != 0 {
		t.Fatalf("partial result = %+v", output)
	}
	factory.failNext.Store(true)
	factory.setAt(t, 1).emit(pclient.Event{Service: pclient.ServiceExtractor, Kind: pclient.EventRemoteClose})
	waitForGeneration(t, c, 3)
	checkStarts(testExtractionIdentity{speechID: 1, sequenceID: 3}, 2)

	// 新接続で採番された値を同じ値で認識・文章処理・合成まで渡せる。
	factory.setAt(t, 2).extractor.results <- extractionForTest("resume", 1, 4, true, []byte{1, 0})
	for range 2 {
		if output := receive(t, c.TextResults()); output.Generation != 3 || output.Value.SpeechID != 1 {
			t.Fatalf("new result = %+v", output)
		}
	}
	if output := receiveSynthesis(t, c); output.Generation != 3 || output.Value.SpeechID != 1 {
		t.Fatalf("new synthesis = %+v", output)
	}
}

func TestExtractorIdentityExhaustionClosesInsteadOfWrapping(t *testing.T) {
	for _, value := range []testExtractionIdentity{
		{speechID: math.MaxInt64, sequenceID: 1},
		{speechID: 0, sequenceID: math.MaxInt64},
	} {
		factory := &fakeFactory{t: t}
		c := newTestCoordinator(t, factory)
		if err := c.Start(context.Background(), "exhausted", "chat"); err != nil {
			t.Fatal(err)
		}
		set := factory.setAt(t, 0)
		set.extractor.results <- extractionForTest("exhausted", value.speechID, value.sequenceID, false, []byte{1, 0})
		receive(t, c.TextResults())
		set.emit(pclient.Event{Service: pclient.ServiceExtractor, Kind: pclient.EventRemoteClose})
		receive(t, c.closeDone)
		if factory.count() != 1 {
			t.Fatal("started another connection after exhausting the identity range")
		}
	}
}
