package output

import "slices"

// ActiveSpeechIDs は未再生の発話キューに残っている発話IDを重複なしの昇順で返す。
func (p *Processor) ActiveSpeechIDs() []int64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.queue) == 0 {
		return nil
	}
	ids := make([]int64, 0, len(p.queue))
	for _, item := range p.queue {
		if item.stream != nil && item.stream.dropped {
			continue
		}
		if !slices.Contains(ids, item.speech.SpeechID) {
			ids = append(ids, item.speech.SpeechID)
		}
	}
	slices.Sort(ids)
	return ids
}

// CancelUtterance は送信境界で対象の未再生PCMを破棄する。
func (p *Processor) CancelUtterance(speechID int64, attemptID *int64) {
	p.sendMu.Lock()
	defer p.sendMu.Unlock()
	p.mu.Lock()
	defer p.mu.Unlock()
	p.streamSequence.Cancel(speechID, attemptID)
	kept := p.queue[:0]
	for _, item := range p.queue {
		if item.speech.SpeechID != speechID || (attemptID != nil && (item.stream == nil || item.stream.attemptID != *attemptID)) {
			kept = append(kept, item)
			continue
		}
		p.queuedSamples -= len(item.speech.PCM) - item.offset
		if item.stream != nil {
			item.stream.dropped = true
			item.speech.PCM = nil
			item.offset = 0
		}
		p.observer.QueueDepthDelta("speech", -1)
		p.observer.PacingAbort("cancelled")
		p.speechAborted.Add(1)
	}
	clear(p.queue[len(kept):])
	p.queue = kept
	p.markQueueHead()
}

// dropQueuedStream は指定のストリーム項目だけをキューから破棄する。呼出元がmuを保持する。
func (p *Processor) dropQueuedStream(target *queuedSpeech) {
	kept := p.queue[:0]
	for _, item := range p.queue {
		if item != target {
			kept = append(kept, item)
			continue
		}
		p.queuedSamples -= len(item.speech.PCM) - item.offset
		if item.stream != nil {
			item.stream.dropped = true
			item.speech.PCM = nil
			item.offset = 0
		}
		p.observer.QueueDepthDelta("speech", -1)
		p.observer.PacingAbort("cancelled")
		p.speechAborted.Add(1)
	}
	clear(p.queue[len(kept):])
	p.queue = kept
	p.markQueueHead()
}
