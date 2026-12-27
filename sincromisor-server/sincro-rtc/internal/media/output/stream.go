package output

import (
	"encoding/binary"
	"errors"
	"math"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/synthdecode"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// StreamBufferSamples は受信済み300msを要求する初期・再開バッファ量と先読みの停止点である。
// 生成不足を完全には防げないため、不足時は音声位置を固定して同量まで再度待つ。
const StreamBufferSamples = SampleRate * 3 / 10

// streamSpeech は一要求の再生位置と不足待機を所有する。baseは同じ発話の過去要求の総サンプル数、
// playedはこの要求内だけの消費数である。droppedは遅延中止後の遅着による復活を防ぐ。
type streamSpeech struct {
	base     uint64
	played   int
	complete bool
	ready    bool
	dropped  bool
	// 初回受理からの各段階を同じ時計で計測する。未到達の時刻はゼロ値とする。
	attemptID      int64
	requestID      int64
	generation     uint64
	receivedAt     time.Time
	readyAt        time.Time
	headAt         time.Time
	firstFrameSent bool
}

// EnqueueChunk は要求ごとに受信PCMを追記し、同じ再生項目の時刻とモーラ位置を維持する。
// 単一区間と要求順序を再検証する。未再生PCMが初期バッファ量以上なら、状態を変えず
// ErrSpeechQueueFullを返し、Sessionが再生時計に合わせて再試行する。終端は待たせない。
// 8要求・120秒の安全上限と世代境界は維持し、ここでは待機や処理担当を作らない。
func (p *Processor) EnqueueChunk(value protocol.SynthesizerChunk) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return ErrOutputClosed
	}
	sequence := p.streamSequence
	if err := sequence.AcceptOutput(value); err != nil {
		return err
	}
	// 取消終端チャンクが直接届いた場合はモーラ検証を行わず、進行中の当該要求だけを破棄して連番を進める。
	if value.Final && value.Cancelled {
		if p.incoming != nil && p.incoming.stream != nil && p.incoming.stream.requestID == value.RequestID {
			p.dropQueuedStream(p.incoming)
			p.incoming = nil
		}
		p.streamSequence = sequence
		return nil
	}
	// 件数上限まで先読みすると長い要求の再生完了を待つことになる。300msから先読みを
	// 抑えれば、一度の待機は最大0.5秒の受信区間程度に収まり、上流の配送期限を圧迫しない。
	if !value.Final && p.queuedSamples >= StreamBufferSamples {
		return ErrSpeechQueueFull
	}
	if value.Sequence == 0 {
		if err := p.beginStream(value); err != nil {
			return err
		}
	}
	item := p.incoming
	if item == nil || item.stream == nil {
		return errors.New("synthesis stream state is missing")
	}
	if value.Final {
		if err := finishStream(item, value.SampleOffset); err != nil {
			return err
		}
		p.streamLastSamples = item.stream.base + uint64(value.SampleOffset)
		p.removeFinishedStream(item)
	} else if !item.stream.dropped {
		if p.queuedSamples+len(value.PCM)/2 > SpeechQueueSampleCapacity {
			return ErrSpeechQueueFull
		}
		// 消費済みの先頭を参照から外して追記する。未消費音声全体の毎回コピーを避け、
		// 受信が再生より速い場合もsliceの成長で保持量を未再生分の上限に制限する。
		remaining := item.speech.PCM[item.offset:]
		pcm := append(remaining, make([]int16, len(value.PCM)/2)...)
		for index := range len(value.PCM) / 2 {
			pcm[len(remaining)+index] = int16(binary.LittleEndian.Uint16(value.PCM[index*2:]))
		}
		item.speech.PCM, item.offset = pcm, 0
		p.queuedSamples += len(value.PCM) / 2
	}
	// 再生時計の起床を待たず、受信側で初めて条件を満たした時刻を固定する。
	if !item.stream.dropped && item.stream.readyAt.IsZero() &&
		(len(item.speech.PCM)-item.offset >= StreamBufferSamples || item.stream.complete) {
		item.stream.readyAt = p.clock.Now()
	}
	p.streamSequence = sequence
	return nil
}

// removeFinishedStream は終端を受理した要求のPCMが残っていなければキューから除く。
// 中止済みの要求は既に除去されている。呼び出し元はmuを保持する。
func (p *Processor) removeFinishedStream(item *queuedSpeech) {
	if item.offset != len(item.speech.PCM) || item.stream.dropped {
		return
	}
	for index, queued := range p.queue {
		if queued != item {
			continue
		}
		p.queue = append(p.queue[:index], p.queue[index+1:]...)
		if index == 0 {
			p.markQueueHead()
		}
		p.observer.QueueDepthDelta("speech", -1)
		return
	}
}

// beginStream は先頭メタデータを一度だけ再生項目へ固定し、本文増分間の発話時刻を連結する。
func (p *Processor) beginStream(value protocol.SynthesizerChunk) error {
	if len(p.queue) >= SpeechQueueCapacity || p.queuedSamples+len(value.PCM)/2 > SpeechQueueSampleCapacity {
		return ErrSpeechQueueFull
	}
	mora := make([]synthdecode.TimedMora, len(value.MoraQueue))
	var seconds float64
	var previous uint64
	for index, input := range value.MoraQueue {
		seconds += input.Length
		end := uint64(math.Round(seconds * SampleRate))
		mora[index] = synthdecode.TimedMora{StartSample: previous, EndSample: end, Vowel: input.Vowel, Text: input.Text}
		previous = end
	}
	var base uint64
	if p.streamLastSpeech == value.SpeechID {
		base = p.streamLastSamples
	}
	item := &queuedSpeech{
		message: value.Message, lastMoraSent: -1,
		speech: synthdecode.DecodedSpeech{SpeechID: value.SpeechID, Mora: mora},
		stream: &streamSpeech{base: base, attemptID: value.AttemptID, requestID: value.RequestID, generation: p.generation, receivedAt: p.clock.Now()},
	}
	p.queue = append(p.queue, item)
	if len(p.queue) == 1 {
		item.stream.headAt = item.stream.receivedAt
	}
	p.incoming = item
	p.streamLastSpeech = value.SpeechID
	p.observer.QueueDepthDelta("speech", 1)
	return nil
}

// finishStream は最後の通知でだけ要求を完成させる。末尾無音の時刻差だけPCM末尾へ収める。
func finishStream(item *queuedSpeech, samples int64) error {
	for index := range item.speech.Mora {
		mora := &item.speech.Mora[index]
		if mora.EndSample <= uint64(samples) {
			continue
		}
		if index != len(item.speech.Mora)-1 || mora.Vowel != nil || mora.Text != nil {
			return errors.New("synthesis mora extends beyond complete PCM")
		}
		mora.EndSample = uint64(samples)
		if mora.StartSample > mora.EndSample {
			return errors.New("synthesis terminal mora begins beyond complete PCM")
		}
	}
	item.stream.complete = true
	return nil
}

// streamReady は完全な20ms枠が届くまでサンプル・モーラを進めず無音を返す。
// 完成済みの末尾だけは端数を無音で埋める。初期待機と再開待機は同じ閾値を使う。
func streamReady(item *queuedSpeech) bool {
	available := len(item.speech.PCM) - item.offset
	if !item.stream.ready && (available >= StreamBufferSamples || item.stream.complete) {
		item.stream.ready = true
	}
	if !item.stream.complete && available < frameSamples {
		item.stream.ready = false
	}
	return item.stream.ready && available > 0
}
