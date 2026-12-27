package output

import (
	"testing"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/synthdecode"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

func TestProcessorActiveSpeechIDsExcludesDroppedAndDeduplicates(t *testing.T) {
	p := newOutputWithFakes(t, &fakeOutputEncoder{}, newFakeOutputTrack(), newFakeOutputClock(), 0)
	defer p.Close()

	// 逐次ストリームの発話1（途中破棄対象）と完成音声の発話3・2を投入する。
	if err := p.EnqueueChunk(protocol.SynthesizerChunk{
		AttemptID: 1, RequestID: 1, SpeechID: 1, Sequence: 0,
		Message: "第一応答", PCM: make([]byte, frameSamples*2),
		MoraQueue: []protocol.SynthesizerMora{{Length: 0.02}},
	}); err != nil {
		t.Fatal(err)
	}
	if err := p.Enqueue("第三応答", synthdecode.DecodedSpeech{SpeechID: 3, PCM: make([]int16, frameSamples)}); err != nil {
		t.Fatal(err)
	}
	if err := p.Enqueue("第二応答A", synthdecode.DecodedSpeech{SpeechID: 2, PCM: make([]int16, frameSamples)}); err != nil {
		t.Fatal(err)
	}
	if err := p.Enqueue("第二応答B", synthdecode.DecodedSpeech{SpeechID: 2, PCM: make([]int16, frameSamples)}); err != nil {
		t.Fatal(err)
	}

	got := p.ActiveSpeechIDs()
	want := []int64{1, 2, 3}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] || got[2] != want[2] {
		t.Fatalf("ActiveSpeechIDs() = %v; want %v", got, want)
	}

	// 発話1を取り消すと、dropped項目はActiveSpeechIDsから除外される。
	p.CancelUtterance(1, nil)
	gotAfter := p.ActiveSpeechIDs()
	wantAfter := []int64{2, 3}
	if len(gotAfter) != len(wantAfter) || gotAfter[0] != wantAfter[0] || gotAfter[1] != wantAfter[1] {
		t.Fatalf("ActiveSpeechIDs() after cancel = %v; want %v", gotAfter, wantAfter)
	}
}
