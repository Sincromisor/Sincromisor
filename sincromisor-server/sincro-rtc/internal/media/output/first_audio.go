package output

import "time"

// firstAudioTiming は送信成功後に記録する識別子と時刻のスナップショットである。
// キューの破棄や更新と独立して扱えるよう、音声やモーラへの参照を持たない。
type firstAudioTiming struct {
	sessionID  string
	speechID   int64
	requestID  int64
	generation uint64
	receivedAt time.Time
	readyAt    time.Time
	headAt     time.Time
}

// SetSessionID は初回音声送出ログに付けるセッションの識別子を設定する。
func (p *Processor) SetSessionID(sessionID string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.sessionID = sessionID
}

// SetGeneration は以降に受理する要求の世代を設定する。
// 呼び出し元は世代切替時にPurgeと新規受理を直列化する。
func (p *Processor) SetGeneration(generation uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.generation = generation
}

// markQueueHead は先頭の除去直後に呼び出し、次の要求の待機時間を確定する。muの保持が必要である。
func (p *Processor) markQueueHead() {
	if len(p.queue) > 0 {
		stream := p.queue[0].stream
		if stream != nil && stream.headAt.IsZero() {
			stream.headAt = p.clock.Now()
		}
	}
}

// takeFirstAudio は再生可能なPCMの取り出し時に一度だけ計測値を確定する。muの保持が必要である。
// 送出に失敗した場合はRunが終了するため、後続フレームで初回送出を再計測しない。
func (p *Processor) takeFirstAudio(item *queuedSpeech) (firstAudioTiming, bool) {
	stream := item.stream
	if stream == nil || stream.firstFrameSent {
		return firstAudioTiming{}, false
	}
	stream.firstFrameSent = true
	if stream.readyAt.IsZero() || stream.headAt.IsZero() {
		now := p.clock.Now()
		if stream.readyAt.IsZero() {
			stream.readyAt = now
		}
		if stream.headAt.IsZero() {
			stream.headAt = now
		}
	}
	return firstAudioTiming{
		sessionID: p.sessionID, speechID: item.speech.SpeechID,
		requestID: stream.requestID, generation: stream.generation,
		receivedAt: stream.receivedAt, readyAt: stream.readyAt, headAt: stream.headAt,
	}, true
}

// logFirstAudio はトラックへの書き込み成功後に、要求単位の経過時間を記録する。
func (p *Processor) logFirstAudio(firstAudio firstAudioTiming, writtenAt time.Time) {
	p.logger.Info("outbound_first_audio_sent",
		"event", "outbound_first_audio_sent",
		"session_id", firstAudio.sessionID,
		"speech_id", firstAudio.speechID,
		"request_id", firstAudio.requestID,
		"generation", firstAudio.generation,
		"buffer_ready_ms", durationMs(firstAudio.readyAt.Sub(firstAudio.receivedAt)),
		"queue_wait_ms", durationMs(firstAudio.headAt.Sub(firstAudio.receivedAt)),
		"first_rtp_ms", durationMs(writtenAt.Sub(firstAudio.receivedAt)),
	)
}

func durationMs(d time.Duration) float64 {
	return float64(max(d, 0)) / float64(time.Millisecond)
}
