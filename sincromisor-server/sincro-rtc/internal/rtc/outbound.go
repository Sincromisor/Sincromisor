package rtc

import (
	"context"
	"errors"
	"time"

	"github.com/oklog/ulid/v2"

	outputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/output"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/synthdecode"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// startOutbound は通信接続後に予約した送信時計と、世代・文字・合成音声の受信処理を開始する。
// 世代通知はgenerationLoopだけが受信し、文字と音声も同じapplyGenerationで世代を検査する。
// 各処理はセッションの中断で停止し、終了処理が完了を待つ。
func (s *Session) startOutbound() {
	if s.translation != nil {
		s.goReserved("translate_clock", func(context.Context) { s.translateClock() })
		return
	}
	s.goReserved("outbound_clock", func(context.Context) { s.outputLoop() })
	if s.echo {
		return
	}
	if s.playback != nil {
		s.goReserved("playback_loop", func(context.Context) { s.playbackLoop() })
		return
	}
	s.goReserved("pipeline_generation", func(context.Context) { s.generationLoop() })
	s.goReserved("pipeline_text", func(context.Context) { s.textOutputLoop() })
	s.goReserved("pipeline_synth", func(context.Context) { s.synthOutputLoop() })
}

// playbackLoop は開始時の本文を1回だけ送り、空になった有限音声キューへ次周回を追加する。
// Output Processorの連続時計を止めず、SpeechIDを周回ごとに変えることで旧telopを次周回と混同しない。
func (s *Session) playbackLoop() {
	if err := s.dispatcher.EnqueueText(protocol.ChatMessage{
		SpeechID: 1, MessageID: ulid.Make().String(), MessageType: "system",
		SpeakerID: "playback", SpeakerName: "再生サンプル", Message: s.playback.Message,
		CreatedAt: float64(time.Now().UnixMilli()) / 1000,
	}); err != nil {
		_ = s.Close("output_backpressure")
		return
	}
	var speechID int64 = 1
	// 音声枠と同じ間隔で消費完了を確認し、未送信の周回は最大1つに保つ。
	ticker := time.NewTicker(outputmedia.FrameDuration)
	defer ticker.Stop()
	for {
		if s.output.Stats().QueuedSpeeches == 0 {
			speech := s.playback.Speech
			speech.SpeechID = speechID
			if err := s.output.Enqueue(s.playback.Message, speech); err != nil {
				if !errors.Is(err, outputmedia.ErrOutputClosed) {
					_ = s.Close("output_backpressure")
				}
				return
			}
			speechID++
		}
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// outputLoop は音声の送信時計を動かし、送信失敗をセッションの終了へ集約する。
func (s *Session) outputLoop() {
	err := s.output.Run(s.ctx)
	if err == nil || errors.Is(err, context.Canceled) {
		return
	}
	s.logger.Error("outbound audio processing stopped", s.mediaFailureAttrs("process_output", err)...)
	_ = s.Close("outbound_error")
}

// generationLoop は後続の出力がなくても世代更新を適用し、古い出力を破棄する。
func (s *Session) generationLoop() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case generation, ok := <-s.pipeline.GenerationChanges():
			if !ok {
				if s.ctx.Err() == nil {
					_ = s.Close("pipeline_output_closed")
				}
				return
			}
			// 通知だけの適用はエラーを返さず、古い通知は無視する。
			_, _ = s.applyGeneration(generation, nil)
		}
	}
}

// textOutputLoop は現世代の文字だけを配送し、配送待ちの上限超過ではセッションを終了する。
func (s *Session) textOutputLoop() {
	for {
		output, ok := s.pipeline.NextText(s.ctx)
		if !ok {
			if s.ctx.Err() == nil {
				_ = s.Close("pipeline_output_closed")
			}
			return
		}
		trackable := !output.Confirmed && output.Value.MessageType != "user"
		applied, err := s.applyGeneration(output.Generation, func() error {
			if trackable {
				defer s.pipeline.AckText(output.Value.SpeechID)
			}
			if trackable && s.pipeline.IsCancelled(output.Generation, output.Value.SpeechID, output.AttemptID) {
				return nil
			}
			return s.dispatcher.EnqueueTextConfirmed(output.Value, output.Confirmed)
		})
		if !applied && trackable {
			s.pipeline.AckText(output.Value.SpeechID)
		}
		if err != nil {
			s.logger.Error("outbound text enqueue failed", "session_id", s.id, "reason", "output_backpressure")
			_ = s.Close("output_backpressure")
			return
		}
	}
}

// synthOutputLoop は再生に合わせてPCM区間を取り込み、不正な区間など追加失敗でセッションを終了する。
func (s *Session) synthOutputLoop() {
	for {
		output, ok := s.pipeline.NextSynth(s.ctx)
		if !ok {
			if s.ctx.Err() == nil {
				_ = s.Close("pipeline_output_closed")
			}
			return
		}
		err := s.handleSynthChunkOutput(output)
		if err != nil {
			s.logger.Error("outbound speech enqueue failed", "session_id", s.id, "reason", "output_backpressure")
			_ = s.Close("output_backpressure")
			return
		}
	}
}

// handleSynthChunkOutput はPCM区間を世代境界内で取り込み、音声の全体復号を挟まず再生時計へ渡す。
// 先読み量に達したら音声枠の間隔で待つ。待機中は世代ロックを解放し、再試行時に世代を検査する。
// 取消・出力終了では待機を解除し、Purge後に旧世代の区間で再生状態を作り直さない。
func (s *Session) handleSynthChunkOutput(value pipeline.Output[protocol.SynthesizerChunk]) error {
	ticker := time.NewTicker(outputmedia.FrameDuration)
	defer ticker.Stop()
	acked := false
	defer func() {
		if !acked && s.pipeline != nil {
			s.pipeline.AckSynth(value.Value.SpeechID)
		}
	}()
	for {
		var cancelled <-chan struct{}
		applied, err := s.applyGeneration(value.Generation, func() error {
			if s.outboundCancelled == nil {
				s.outboundCancelled = make(chan struct{})
			}
			cancelled = s.outboundCancelled
			if s.pipeline != nil && s.pipeline.IsCancelled(value.Generation, value.Value.SpeechID, value.Value.AttemptID) {
				acked = true
				s.pipeline.AckSynth(value.Value.SpeechID)
				return nil
			}
			enqueueErr := s.output.EnqueueChunk(value.Value)
			if !errors.Is(enqueueErr, outputmedia.ErrSpeechQueueFull) && s.pipeline != nil {
				acked = true
				s.pipeline.AckSynth(value.Value.SpeechID)
			}
			return enqueueErr
		})
		if !applied {
			return nil
		}
		if errors.Is(err, outputmedia.ErrOutputClosed) {
			return nil
		}
		if !errors.Is(err, outputmedia.ErrSpeechQueueFull) {
			return err
		}
		select {
		case <-s.ctx.Done():
			return nil
		case <-ticker.C:
		case <-cancelled:
		}
	}
}

// handleSynthOutput は復号前後の世代を検査し、現世代の結果だけを発話キューへ追加する。
// 復号中に終了または再初期化した場合は、Enqueueの終了判定または世代の再検査で結果を拒否する。
func (s *Session) handleSynthOutput(output pipeline.Output[protocol.SynthesizerResult]) error {
	accepted, _ := s.applyGeneration(output.Generation, nil)
	if !accepted {
		return nil
	}
	decoded, err := s.synthDecoder.Decode(s.ctx, output.Value)
	if err != nil {
		if s.isCurrentGeneration(output.Generation) && s.ctx.Err() == nil {
			codecErrorKind, codecErrorReason := codecErrorDetails(err)
			attrs := []any{"session_id", s.id, "speech_id", output.Value.SpeechID, "generation", output.Generation, "reason", "codec_error", "codec_error_kind", codecErrorKind, "codec_error_reason", codecErrorReason}
			s.logger.Error("synthesized audio decode failed", append(attrs, synthdecode.DiagnosticAttrs(err)...)...)
			s.metrics().CodecError("decode_synth")
			_ = s.Close("codec_error")
		} else if attrs := synthdecode.DiagnosticAttrs(err); len(attrs) > 0 {
			// 終了・世代変更中の失敗は診断だけを残し、新しい世代を終了させない。
			s.logger.Info("synthesized audio decode interrupted", append(attrs, "session_id", s.id, "speech_id", output.Value.SpeechID)...)
		}
		return nil
	}
	_, err = s.applyGeneration(output.Generation, func() error {
		return s.output.Enqueue(output.Value.Message, decoded)
	})
	if errors.Is(err, outputmedia.ErrOutputClosed) {
		return nil
	}
	return err
}

// codecErrorDetails はdecoder原因をログ用の固定値域へ閉じ、Causeの自由文を観測境界へ出さない。
func codecErrorDetails(err error) (string, string) {
	var decodeErr *synthdecode.DecodeError
	if !errors.As(err, &decodeErr) {
		return "unknown", "unknown"
	}
	codecErrorKind := string(decodeErr.Kind)
	if decodeErr.Kind != synthdecode.ErrorInvalid {
		return codecErrorKind, "unknown"
	}
	switch decodeErr.Reason {
	case "empty_voice", "decoded_pcm_invalid", "speaking_time_mismatch", "mora_timing_invalid", "input_timing_invalid":
		return codecErrorKind, decodeErr.Reason
	default:
		return codecErrorKind, "unknown"
	}
}

// applyGeneration は世代通知と文字・合成音声の出力を一つのロックで適用する。
// 新しい世代では音声・文字・テロップを破棄してからactionを実行する。nilは通知のみを表す。
// ゼロまたは古い世代はfalseで拒否する。trueは世代を受理したことを表し、actionの失敗はerrorで返す。
func (s *Session) applyGeneration(generation uint64, action func() error) (bool, error) {
	if generation == 0 {
		return false, nil
	}
	s.outboundMu.Lock()
	defer s.outboundMu.Unlock()
	if generation < s.outboundGeneration {
		return false, nil
	}
	if generation > s.outboundGeneration {
		s.output.Purge()
		// 新世代の要求を受理する前に、出力側の計測用世代も更新する。
		s.output.SetGeneration(generation)
		s.dispatcher.Purge()
		s.outboundGeneration = generation
	}
	if action != nil {
		return true, action()
	}
	return true, nil
}

// isCurrentGeneration は復号中の世代変更を確認し、古い合成結果の失敗で現世代を終了させない。
func (s *Session) isCurrentGeneration(generation uint64) bool {
	s.outboundMu.Lock()
	defer s.outboundMu.Unlock()
	return generation == s.outboundGeneration
}
