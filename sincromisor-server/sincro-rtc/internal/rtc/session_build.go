package rtc

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/pion/webrtc/v4"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/diagnostics"
	inputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/input"
	outputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/output"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/playback"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/synthdecode"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/observability"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/rtc/datachannel"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate"
)

// newSession は検証済みdependencyからPeerConnection、input.Processor、codec、lifecycle ownerを組み立てる。
//
// talk modeとdependencyをresource作成前に拒否する。成功後の所有resourceはSession.Closeだけが破棄し、
// setup途中の失敗は作成済みresourceを同期的に巻き戻してregistryへ公開しない。SynthDecoderは
// process-wide非所有参照なのでcloserへ加えず、Session終了後も他Sessionが同じpointerを利用できる。
func newSession(
	id string,
	talkMode string,
	configuration webrtc.Configuration,
	gatherTimeout time.Duration,
	coordinator *pipeline.Coordinator,
	synthDecoder *synthdecode.Decoder,
	inputObserver inputmedia.Observer,
	clock Clock,
	logger *slog.Logger,
	onClosed func(string),
	api *webrtc.API,
	options ...sessionOptions,
) (*Session, error) {
	option := sessionOptions{}
	if len(options) > 1 {
		return nil, errors.New("rtc session accepts one options value")
	}
	if len(options) == 1 {
		option = options[0]
	}
	playbackMaterial := option.playback
	if id == "" || (talkMode != "chat" && talkMode != "sincro" && talkMode != "echo" && talkMode != "playback" && talkMode != "translate") {
		return nil, errors.New("rtc session identity or talk mode is invalid")
	}
	if synthDecoder == nil || inputObserver == nil || clock == nil || logger == nil || onClosed == nil || (talkMode != "echo" && talkMode != "playback" && talkMode != "translate" && coordinator == nil) || (talkMode == "playback" && playbackMaterial == nil) || (talkMode == "translate" && option.translation == nil) {
		return nil, errors.New("rtc session dependencies must not be nil")
	}
	recorder := observability.Discard()
	if option.recorder != nil {
		recorder = option.recorder
	}
	input, err := inputmedia.New(inputObserver)
	if err != nil {
		return nil, err
	}
	lifecycle, err := newSessionLifecycle(clock)
	if err != nil {
		return nil, err
	}
	pc, err := newPeerConnection(configuration, gatherTimeout, api)
	if err != nil {
		return nil, fmt.Errorf("create peer connection: %w", err)
	}
	encoder, err := outputmedia.NewEncoder()
	if err != nil {
		_ = pc.Close()
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	session := &Session{
		translation: option.translation, id: id, talkMode: talkMode, echo: talkMode == "echo", playback: playbackMaterial, pc: pc, pipeline: coordinator, synthDecoder: synthDecoder, input: input, logger: logger,
		onClosed: onClosed, lifecycle: lifecycle, ctx: ctx, cancel: cancel,
		encoder: encoder, done: make(chan struct{}), recorder: recorder,
	}
	// 通知はrecoverのdeferから同期呼出しされるため、ここでも発生時のスタックを取得できる。
	if coordinator != nil {
		if err := coordinator.ConfigureRuntime(recorder, func(stage string) {
			logger.Error("pipeline worker panic", "session_id", id, "stage", stage, "reason", "panic", "panic_frames", diagnostics.CapturePanic().Frames)
			_ = session.Close("panic")
		}); err != nil {
			_ = pc.Close()
			_ = encoder.Close()
			cancel()
			return nil, err
		}
	}
	dispatcher, err := datachannel.New(ctx, logger, func(err error) {
		if talkMode == "translate" {
			logger.Error("data channel dispatcher stopped", "session_id", id, "reason", "data_channel_error")
		} else {
			logger.Error("data channel dispatcher stopped", "session_id", id, "reason", "data_channel_error", "error", err)
		}
		_ = session.Close("data_channel_error")
	}, datachannel.Options{
		Recorder: recorder,
		RecoverPanic: func(stage string) {
			logger.Error("data channel callback panic", "session_id", id, "stage", stage, "reason", "panic", "panic_frames", diagnostics.CapturePanic().Frames)
			_ = session.Close("panic")
		},
	})
	if err != nil {
		_ = pc.Close()
		_ = encoder.Close()
		cancel()
		return nil, err
	}
	session.dispatcher = dispatcher
	session.negotiateUpdate = session.negotiateDescription
	session.candidateApplier = session.addCandidate
	if err := session.installOutboundTrack(); err != nil {
		_ = pc.Close()
		_ = encoder.Close()
		_ = dispatcher.Close()
		cancel()
		return nil, err
	}
	output, err := outputmedia.New(
		encoder,
		pionSampleWriter{track: session.outboundTrack},
		dispatcher.EnqueueTelop,
		logger,
		recorder,
	)
	if err != nil {
		_ = pc.Close()
		_ = encoder.Close()
		_ = dispatcher.Close()
		cancel()
		return nil, err
	}
	session.output = output
	session.closers = sessionResourceClosers{
		peer:       pc.Close,
		codec:      encoder.Close,
		output:     output.Close,
		dispatcher: dispatcher.Close,
		pipeline:   closeCoordinator(coordinator),
	}
	session.installCallbacks()
	logger.Info("rtc session created", "session_id", id)
	return session, nil
}

// sessionOptions は診断素材と任意の観測先を型付きで渡す。ゼロ値は通常会話と破棄用観測先を使う。
// 素材はSessionが非所有参照し、PCMの内容は変更しない。
type sessionOptions struct {
	translation *translate.Bridge
	playback    *playback.Material
	recorder    observability.Recorder
}

func closeCoordinator(coordinator *pipeline.Coordinator) func() error {
	if coordinator == nil {
		return nil
	}
	return coordinator.Close
}

// newPeerConnection はHTTP Answer生成deadlineをPion内部のSTUN transaction上限へ伝播する。
//
// request contextだけを先に返すと、Pionの既定STUN gatherが背後で継続し、Closeとregistry removeが
// 最大数秒遅れる。process共有APIがある場合はstartup済みのUDP mux設定を必ず再利用し、local test用
// APIがない場合だけ正数durationを新しいSettingEngineへ設定する。
func newPeerConnection(
	configuration webrtc.Configuration,
	gatherTimeout time.Duration,
	api *webrtc.API,
) (*webrtc.PeerConnection, error) {
	if api != nil {
		return api.NewPeerConnection(configuration)
	}
	if gatherTimeout <= 0 {
		return webrtc.NewPeerConnection(configuration)
	}
	settings := webrtc.SettingEngine{}
	settings.SetSTUNGatherTimeout(gatherTimeout)
	localAPI := webrtc.NewAPI(webrtc.WithSettingEngine(settings))
	return localAPI.NewPeerConnection(configuration)
}
