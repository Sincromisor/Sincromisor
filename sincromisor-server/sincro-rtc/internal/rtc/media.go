package rtc

import (
	"context"
	"errors"
	"fmt"
	"io"
	"time"

	medialog "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media"
	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"

	inputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/input"
	outputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/output"
)

// installOutboundTrack はAnswer生成前に継続outbound audio trackとRTCP senderをsessionへ登録する。
//
// transport未始動のsender.ReadはPeerConnection.Closeで解除されない場合があるため、RTCP drainと
// output pacingはconnected callback後にだけ開始する。これによりgather timeout sessionはgoroutineを持たない。
func (s *Session) installOutboundTrack() error {
	track, err := webrtc.NewTrackLocalStaticSample(
		webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: outputmedia.SampleRate, Channels: 2},
		"sincromisor-voice",
		"sincro-rtc",
	)
	if err != nil {
		return fmt.Errorf("create outbound audio track: %w", err)
	}
	sender, err := s.pc.AddTrack(track)
	if err != nil {
		return fmt.Errorf("add outbound audio track: %w", err)
	}
	s.outboundTrack = track
	s.outboundSender = sender
	return nil
}

// startRTCPDrain はconnected senderのfeedbackを読み、interceptor backpressureを解消する。
//
// connected後はPeerConnection.CloseがReadを解除する。goroutineはtransportReadyがlifecycle mutex内で
// WaitGroup予約した後に開始し、cleanupは解除とjoinを同じSession ownershipで完了する。
func (s *Session) startRTCPDrain(sender interface {
	Read([]byte) (int, interceptor.Attributes, error)
}) {
	s.goReserved("rtcp_reader", func(context.Context) {
		buffer := make([]byte, 1500)
		for {
			n, _, readErr := sender.Read(buffer)
			if readErr != nil {
				if s.ctx.Err() == nil {
					s.logger.Error("rtcp reader stopped", s.mediaFailureAttrs("read_rtcp", readErr)...)
					_ = s.Close("media_read_error")
				}
				return
			}
			packets, err := rtcp.Unmarshal(buffer[:n])
			if err != nil {
				s.metrics().RTCPFeedback("other")
				continue
			}
			s.recordRTCPPackets(packets, time.Now())
		}
	})
}

// recordRTCPPacketsはfeedbackを有限なpacket分類とReceiver Reportの品質値へ変換する。
// RTTはRFC 3550のNTP中間32 bit演算を使い、LSRのないreportは損失だけを記録してRTTを省く。
func (s *Session) recordRTCPPackets(packets []rtcp.Packet, now time.Time) {
	for _, packet := range packets {
		switch typed := packet.(type) {
		case *rtcp.SenderReport:
			s.metrics().RTCPFeedback("sr")
		case *rtcp.ReceiverReport:
			s.metrics().RTCPFeedback("rr")
			for _, report := range typed.Reports {
				rtt := -1.0
				if report.LastSenderReport != 0 {
					// RFC 3550のcompact NTP値は32 bitで折り返す。符号なし減算により、
					// 折返しをまたいだ経過時間を保つ。
					elapsed := ntpMiddle32(now) - report.LastSenderReport - report.Delay
					rtt = float64(elapsed) / 65536
				}
				s.metrics().RTCPQuality(float64(report.FractionLost)/256, rtt)
			}
		case *rtcp.TransportLayerNack:
			s.metrics().RTCPFeedback("nack")
		default:
			s.metrics().RTCPFeedback("other")
		}
	}
}

func ntpMiddle32(value time.Time) uint32 {
	const ntpEpochOffset = uint64(2208988800)
	seconds := uint64(value.Unix()) + ntpEpochOffset
	fraction := uint64(value.Nanosecond()) * (uint64(1) << 32) / uint64(time.Second)
	return uint32((seconds<<16 | fraction>>16) & 0xffffffff)
}

// startInbound は受理済みの唯一のaudio trackをsession context配下のinput.Processorへ接続する。
//
// acceptAudioTrackがWaitGroupを予約済みなので、ここでは追加しない。readerはreadiness前から開始し、
// Coordinator running前のframeはinput.Processorがunavailableとしてdropする。cancelは終了通知だけとし、
// 正常EOFはbrowser側入力の終了としてnormal closeへ集約する。decode/submit/observer failureは
// media_errorとして同じclose-onceへ戻す。
func (s *Session) startInbound(reader inputmedia.RTPReader) {
	s.goReserved("inbound_processor", func(context.Context) {
		submit := s.pipelineSubmit
		if s.translation != nil {
			submit = s.translation.Submit
		} else if s.echo {
			submit = s.submitEchoPCM
		} else if s.playback != nil {
			// playbackは入力を再生へ混入させず、RTP readerを継続消費して送信側の詰まりを防ぐ。
			submit = discardPlaybackPCM
		}
		err := s.input.Run(s.ctx, reader, submit)
		switch {
		case errors.Is(err, io.EOF):
			_ = s.Close("normal")
		case err != nil && !errors.Is(err, context.Canceled):
			s.logger.Error("inbound audio processing stopped", s.mediaFailureAttrs("process_input", err)...)
			_ = s.Close("media_error")
		}
	})
}

func discardPlaybackPCM([]byte) error { return nil }

func (s *Session) pipelineSubmit(pcm []byte) error { return s.pipeline.SubmitPCM(pcm) }

// submitEchoPCM は入力Processorが出力する16 kHz s16leを48 kHz monoへ整数比で拡張する。
// Opus出力は48 kHzを要求し、echoでは音質変換より短い診断経路を優先するため各sampleを3回複製する。
func (s *Session) submitEchoPCM(pcm []byte) error {
	if len(pcm)%2 != 0 {
		return errors.New("echo pcm must contain int16 samples")
	}
	upsampled := make([]int16, 0, len(pcm)*3/2)
	for offset := 0; offset < len(pcm); offset += 2 {
		sample := int16(pcm[offset]) | int16(pcm[offset+1])<<8
		upsampled = append(upsampled, sample, sample, sample)
	}
	return s.output.EnqueueEchoPCM(upsampled)
}

// rtpReader はPion TrackRemoteをinput.RTPReader境界へ適合させる。
type rtpReader struct {
	track *webrtc.TrackRemote
}

type pionSampleWriter struct {
	track *webrtc.TrackLocalStaticSample
}

// WriteSampleは論理clock付きsampleをPionのduration駆動packetizerへ渡す。
//
// 通常frameはDurationから960 timestamp tick進む。期限切れslotがあるframeは
// MediaSample.PrevDroppedPacketsを保持したまま渡し、Pionにtimestampとsequence numberをskipさせる。
// SamplePosition/RTPTimestampはprocessor側の64/32 bit clock検証用である。
func (w pionSampleWriter) WriteSample(sample outputmedia.Sample) error {
	return w.track.WriteSample(sample.MediaSample)
}

func (r rtpReader) ReadRTP() (*rtp.Packet, interceptor.Attributes, error) {
	return r.track.ReadRTP()
}

// mediaFailureAttrs は音声エラーから操作・安全な型と原因だけを取り出す。
// 入出力時計には世代を推測で付けず、実際の発話を保持する場合だけIDを添える。
func (s *Session) mediaFailureAttrs(operation string, err error) []any {
	var failure *medialog.OperationError
	attrs := []any{"session_id", s.id}
	if errors.As(err, &failure) {
		operation = failure.Operation
		if failure.SpeechID != nil {
			attrs = append(attrs, "speech_id", *failure.SpeechID)
		}
	}
	attrs = append(attrs, "operation", operation)
	return append(attrs, pclient.FailureAttrs(err)...)
}
