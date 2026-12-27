package datachannel

// queuedEvent は送信前に発話単位で破棄できるイベントである。
type queuedEvent struct {
	payload    []byte
	speechID   int64
	cancelable bool
	cancelled  chan struct{}
}

// CancelSpeech は指定発話の未送信応答とテロップを破棄する。
func (d *Dispatcher) CancelSpeech(speechID int64) {
	d.sendMu.Lock()
	defer d.sendMu.Unlock()
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, event := range []*queuedEvent{d.textPending, d.telopPending} {
		if event != nil && event.cancelable && event.speechID == speechID {
			select {
			case <-event.cancelled:
			default:
				close(event.cancelled)
			}
		}
	}
	d.textQueue = d.cancelQueue(d.textQueue, speechID, "text")
	d.telopQueue = d.cancelQueue(d.telopQueue, speechID, "telop")
}

func (d *Dispatcher) cancelQueue(queue []queuedEvent, speechID int64, name string) []queuedEvent {
	kept := queue[:0]
	for _, event := range queue {
		if event.cancelable && event.speechID == speechID {
			d.recorder.QueueDepthDelta(name, -1)
			continue
		}
		kept = append(kept, event)
	}
	clear(queue[len(kept):])
	return kept
}
