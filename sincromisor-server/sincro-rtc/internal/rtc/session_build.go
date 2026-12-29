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

// sessionBuildParams は単一 Session の構築に必要な依存と設定を束ねる。
type sessionBuildParams struct {
	id            string
	talkMode      string
	owner         SessionOwner
	configuration webrtc.Configuration
	gatherTimeout time.Duration
	coordinator   *pipeline.Coordinator
	synthDecoder  *synthdecode.Decoder
	inputObserver inputmedia.Observer
	clock         Clock
	logger        *slog.Logger
	onClosed      func(string)
	api           *webrtc.API
	options       sessionOptions
}

func validateSessionBuildParams(params sessionBuildParams) error {
	switch params.talkMode {
	case "chat", "sincro", "echo", "playback", "translate":
	default:
		return errors.New("rtc session identity or talk mode is invalid")
	}
	if params.id == "" {
		return errors.New("rtc session identity or talk mode is invalid")
	}
	needsCoordinator := params.talkMode != "echo" && params.talkMode != "playback" && params.talkMode != "translate"
	if params.synthDecoder == nil ||
		params.inputObserver == nil ||
		params.clock == nil ||
		params.logger == nil ||
		params.onClosed == nil ||
		(needsCoordinator && params.coordinator == nil) ||
		(params.talkMode == "playback" && params.options.playback == nil) ||
		(params.talkMode == "translate" && params.options.translation == nil) {
		return errors.New("rtc session dependencies must not be nil")
	}
	return nil
}

// newSession は検証済みdependencyからPeerConnection、input.Processor、codec、lifecycle ownerを組み立てる。
//
// talk modeとdependencyをresource作成前に拒否する。成功後の所有resourceはSession.Closeだけが破棄し、
// setup途中の失敗は作成済みresourceを同期的に巻き戻してregistryへ公開しない。SynthDecoderは
// process-wide非所有参照なのでcloserへ加えず、Session終了後も他Sessionが同じpointerを利用できる。
func newSession(params sessionBuildParams) (*Session, error) {
	if err := validateSessionBuildParams(params); err != nil {
		return nil, err
	}
	recorder := observability.Discard()
	if params.options.recorder != nil {
		recorder = params.options.recorder
	}
	input, err := inputmedia.New(params.inputObserver)
	if err != nil {
		return nil, err
	}
	lifecycle, err := newSessionLifecycle(params.clock)
	if err != nil {
		return nil, err
	}
	pc, err := newPeerConnection(params.configuration, params.gatherTimeout, params.api)
	if err != nil {
		return nil, fmt.Errorf("create peer connection: %w", err)
	}

	// 構築途中で失敗した場合は登録済みの解放処理を逆順に実行して資源リークを防ぐ。
	committed := false
	var rollbacks []func()
	addRollback := func(fn func()) { rollbacks = append(rollbacks, fn) }
	defer func() {
		if committed {
			return
		}
		for i := len(rollbacks) - 1; i >= 0; i-- {
			rollbacks[i]()
		}
	}()
	addRollback(func() { _ = pc.Close() })

	encoder, err := outputmedia.NewEncoder()
	if err != nil {
		return nil, err
	}
	addRollback(func() { _ = encoder.Close() })

	ctx, cancel := context.WithCancel(context.Background())
	addRollback(cancel)

	owner := params.owner
	if owner.UserID == "" {
		owner = DefaultLocalOwner
	}
	session := &Session{
		translation:  params.options.translation,
		id:           params.id,
		talkMode:     params.talkMode,
		owner:        owner,
		echo:         params.talkMode == "echo",
		playback:     params.options.playback,
		pc:           pc,
		pipeline:     params.coordinator,
		synthDecoder: params.synthDecoder,
		input:        input,
		logger:       params.logger,
		onClosed:     params.onClosed,
		lifecycle:    lifecycle,
		ctx:          ctx,
		cancel:       cancel,
		encoder:      encoder,
		done:         make(chan struct{}),
		recorder:     recorder,
	}
	if err := configureSessionPipeline(session, params.coordinator, recorder, params.options.bargeIn, params.options.preemptive); err != nil {
		return nil, err
	}
	dispatcher, err := newSessionDispatcher(session, recorder)
	if err != nil {
		return nil, err
	}
	addRollback(func() { _ = dispatcher.Close() })

	session.dispatcher = dispatcher
	session.negotiateUpdate = session.negotiateDescription
	session.candidateApplier = session.addCandidate
	if err := session.installOutboundTrack(); err != nil {
		return nil, err
	}
	output, err := outputmedia.New(
		encoder,
		pionSampleWriter{track: session.outboundTrack},
		dispatcher.EnqueueTelop,
		params.logger,
		recorder,
	)
	if err != nil {
		return nil, err
	}
	output.SetSessionID(params.id)
	session.output = output
	session.closers = sessionResourceClosers{
		peer:       pc.Close,
		codec:      encoder.Close,
		output:     output.Close,
		dispatcher: dispatcher.Close,
		pipeline:   closeCoordinator(params.coordinator),
	}
	session.installCallbacks()
	committed = true
	params.logger.Info("rtc session created", "session_id", params.id)
	return session, nil
}

func configureSessionPipeline(
	session *Session,
	coordinator *pipeline.Coordinator,
	recorder observability.Recorder,
	bargeIn pipeline.BargeInConfig,
	preemptive pipeline.PreemptiveConfig,
) error {
	if coordinator == nil {
		return nil
	}
	// 通知はrecoverのdeferから同期呼出しされるため、ここでも発生時のスタックを取得できる。
	if err := coordinator.ConfigureRuntime(recorder, func(stage string) {
		session.logger.Error(
			"pipeline worker panic",
			"session_id", session.id,
			"stage", stage,
			"reason", "panic",
			"panic_frames", diagnostics.CapturePanic().Frames,
		)
		_ = session.Close("panic")
	}); err != nil {
		return err
	}
	if err := coordinator.ConfigureSpeaker(pipeline.SpeakerIdentity{
		UserID:      session.owner.UserID,
		DisplayName: session.owner.DisplayName,
		Role:        session.owner.Role,
	}); err != nil {
		return err
	}
	if bargeIn.Enabled {
		if err := coordinator.ConfigureBargeIn(bargeIn, session.handleBargeIn); err != nil {
			return err
		}
	}
	if preemptive.Enabled && session.talkMode == "chat" {
		return coordinator.ConfigurePreemptive(preemptive)
	}
	return nil
}

func newSessionDispatcher(
	session *Session,
	recorder observability.Recorder,
) (*datachannel.Dispatcher, error) {
	return datachannel.New(session.ctx, session.logger, func(err error) {
		if session.talkMode == "translate" {
			session.logger.Error("data channel dispatcher stopped", "session_id", session.id, "reason", "data_channel_error")
		} else {
			session.logger.Error("data channel dispatcher stopped", "session_id", session.id, "reason", "data_channel_error", "error", err)
		}
		_ = session.Close("data_channel_error")
	}, datachannel.Options{
		Recorder: recorder,
		RecoverPanic: func(stage string) {
			session.logger.Error(
				"data channel callback panic",
				"session_id", session.id,
				"stage", stage,
				"reason", "panic",
				"panic_frames", diagnostics.CapturePanic().Frames,
			)
			_ = session.Close("panic")
		},
	})
}

// sessionOptions は診断素材と任意の観測先を型付きで渡す。ゼロ値は通常会話と破棄用観測先を使う。
// 素材はSessionが非所有参照し、PCMの内容は変更しない。
type sessionOptions struct {
	translation *translate.Bridge
	playback    *playback.Material
	recorder    observability.Recorder
	bargeIn     pipeline.BargeInConfig
	preemptive  pipeline.PreemptiveConfig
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
