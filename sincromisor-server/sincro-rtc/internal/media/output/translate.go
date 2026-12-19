package output

import "encoding/binary"

// TranslateFrames は24kHzから48kHzへの線形補間と20ms未満の端数をセッション内で保持する。
type TranslateFrames struct {
	previous    int16
	initialized bool
	pending     []int16
}

// Append はPCMを連続補間し、既存の端数に連結する。
func (q *TranslateFrames) Append(pcm []byte) {
	for i := 0; i < len(pcm); i += 2 {
		sample := int16(binary.LittleEndian.Uint16(pcm[i:]))
		if !q.initialized {
			q.previous = sample
			q.initialized = true
		}
		q.pending = append(q.pending, int16((int32(q.previous)+int32(sample))/2), sample)
		q.previous = sample
	}
}

// Frame は完全な20ms枠を取り出し、終端時のみ端数を無音で埋める。
func (q *TranslateFrames) Frame(done bool) []int16 {
	if len(q.pending) < 960 && (!done || len(q.pending) == 0) {
		return nil
	}
	frame := make([]int16, 960)
	n := copy(frame, q.pending)
	q.pending = q.pending[n:]
	return frame
}

// HasFrame は次の20ms枠を書き出せるかを返す。
func (q *TranslateFrames) HasFrame() bool { return len(q.pending) >= 960 }

// Empty は未送出の端数も残っていないかを返す。
func (q *TranslateFrames) Empty() bool { return len(q.pending) == 0 }
