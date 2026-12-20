package rtc

import (
	"context"
	"encoding/json"
	"time"

	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"

	outputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/output"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate/protocol"
)

const (
	translateFrameInterval      = 20 * time.Millisecond
	translateFinishTimeout      = 15 * time.Second
	translateSilentFrameSamples = 960
	translateMaxControlBytes    = 64 << 10
)

// startTranslation はtext_ch接続後に下流通信を開始する。Sessionの終了処理が担当goroutineを待つ。
func (s *Session) startTranslation() {
	s.lifecycle.mu.Lock()
	if s.lifecycle.terminalLocked() {
		s.lifecycle.mu.Unlock()
		return
	}
	s.wg.Add(1)
	s.lifecycle.mu.Unlock()

	s.goReserved("translate_connection", func(ctx context.Context) {
		s.recordTranslate("started", "normal")
		s.logger.Info("translate session started", "session_id", s.id)
		err := s.translation.Run(ctx, s.translateStatus)
		if err != nil && ctx.Err() == nil {
			s.failTranslation(translate.CodeOf(err))
		}
	})
}

// registerTranslateControl はopen通知より先に上りfinishの受信を準備する。
func (s *Session) registerTranslateControl(channel *webrtc.DataChannel) {
	channel.OnMessage(func(message webrtc.DataChannelMessage) {
		s.SafeCallback("translate_control", func() {
			if !message.IsString || len(message.Data) > translateMaxControlBytes {
				return
			}
			fields, err := protocol.DecodeJSONObject(message.Data)
			var kind string
			if err != nil || len(fields) != 1 || json.Unmarshal(fields["type"], &kind) != nil || kind != "translate_finish" {
				return
			}
			s.translation.Finish()
		})()
	})
}

func (s *Session) translateStatus(event protocol.SpeechTranslatorEvent) error {
	payload := map[string]any{"type": "translate_status", "status": event.EventType}
	if event.Late != nil {
		payload["late"] = *event.Late
	}
	if event.ErrorCode != nil {
		payload["code"] = *event.ErrorCode
	}
	return s.dispatcher.EnqueueJSON(payload)
}

func (s *Session) applyTranslateEvent(
	event protocol.SpeechTranslatorEvent,
	frames *outputmedia.TranslateFrames,
	sequence *int64,
) (done bool, ok bool) {
	switch event.EventType {
	case "audio":
		frames.Append(event.AudioPCM)
		return false, true
	case "text":
		*sequence++
		payload := map[string]any{"type": "translate_text", "sequence": *sequence, "text": *event.Text}
		if s.dispatcher.EnqueueJSON(payload) != nil {
			_ = s.Close("output_backpressure")
			return false, false
		}
		return false, true
	case "done":
		return true, true
	default:
		return false, true
	}
}

// translateClock は単一FIFOの音声を20msずつ送出し、先行音声を消化後に文字を配送する。
func (s *Session) translateClock() {
	ticker := time.NewTicker(translateFrameInterval)
	defer ticker.Stop()
	var frames outputmedia.TranslateFrames
	var sequence int64
	done, notified := false, false
	finished := s.translation.FinishSent()
	var deadline <-chan time.Time
	var timer *time.Timer
	defer func() {
		if timer != nil {
			timer.Stop()
		}
	}()
	for {
		if s.translateFailed.Load() {
			return
		}
		// 完全枠が残る間は次のイベントを取り出さない。端数だけなら文字を即時配送できる。
		var events <-chan protocol.SpeechTranslatorEvent
		if !done && !frames.HasFrame() {
			events = s.translation.Events()
		}
		select {
		case <-s.ctx.Done():
			return
		case <-finished:
			finished = nil
			timer = time.NewTimer(translateFinishTimeout)
			deadline = timer.C
		case <-deadline:
			s.failTranslation(translate.CodeSessionTimeout)
			return
		case event := <-events:
			eventDone, ok := s.applyTranslateEvent(event, &frames, &sequence)
			if !ok {
				return
			}
			if eventDone {
				done = true
			}
		case <-ticker.C:
			frame := frames.Frame(done)
			if frame == nil {
				frame = make([]int16, translateSilentFrameSamples)
			}
			if !s.writeTranslateFrame(frame) {
				return
			}
		}
		if done && !notified && frames.Empty() {
			notified = true
			if timer != nil {
				timer.Stop()
			}
			deadline = nil
			finished = nil
			if s.translateStatus(protocol.SpeechTranslatorEvent{EventType: "done"}) != nil {
				_ = s.Close("output_backpressure")
				return
			}
		}
	}
}

func (s *Session) writeTranslateFrame(frame []int16) bool {
	packet, err := s.encoder.Encode(frame)
	if err != nil {
		_ = s.Close("codec_error")
		return false
	}
	if s.outboundTrack.WriteSample(media.Sample{Data: packet, Duration: translateFrameInterval}) != nil {
		_ = s.Close("media_write_error")
		return false
	}
	return true
}

func (s *Session) recordTranslate(event, reason string) {
	if recorder, ok := s.metrics().(interface{ TranslateSession(string, string) }); ok {
		recorder.TranslateSession(event, reason)
	}
}

// failTranslation は競合する通信異常と時間切れのうち一つだけを通知し、送信後に終了する。
func (s *Session) failTranslation(code string) {
	if !s.translateFailed.CompareAndSwap(false, true) {
		return
	}
	s.logger.Warn("translate session failed", "session_id", s.id, "reason", code)
	_ = s.translateStatus(protocol.SpeechTranslatorEvent{EventType: "error", ErrorCode: &code})
	_ = s.dispatcher.WaitTextSent(s.ctx)
	_ = s.Close(code)
}
