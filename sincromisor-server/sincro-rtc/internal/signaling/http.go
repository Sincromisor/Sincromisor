// Package signaling は既存 Frontend RTC HTTP 契約と Pion session manager を接続する。
package signaling

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/observability"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/rtc"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/signaling/offer"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/staticvrm"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate"
)

const (
	apiPrefix       = "/api/v1/RTCSignalingServer/"
	configPath      = apiPrefix + "config.json"
	offerPath       = apiPrefix + "offer"
	candidatePath   = apiPrefix + "candidate"
	statusesPath    = apiPrefix + "statuses"
	livenessPath    = "/health/live"
	readinessPath   = "/health/ready"
	metricsPath     = "/metrics"
	maxRequestBytes = 1 << 20
	maxSDPBytes     = 256 << 10
	// maxCandidateBytesは通常browser candidateに余裕を持たせつつ単一fieldのmemory abuseを拒否する。
	maxCandidateBytes = 8 << 10
)

var errRequestBodyTooLarge = errors.New("request body too large")

// SessionService はHTTP boundaryが必要とするinitial/update/candidate/session count操作を表す。
//
// productionではrtc.Managerが実装し、typed unknown/closed/conflict/capacity errorを返す。testでは
// WebRTC transportを起動せずHTTP status/timeout変換を検証し、schemaやretry policyはHTTP側に残す。
type SessionService interface {
	Create(context.Context, rtc.Offer) (rtc.Answer, error)
	Update(context.Context, rtc.UpdateOffer) (rtc.Answer, error)
	AddCandidate(string, uint64, *rtc.Candidate) (bool, error)
	AddCandidateForOwner(string, string, uint64, *rtc.Candidate) (bool, error)
	Count() int
}

// Server はsignaling・端末診断とbuild済みFrontendの同一オリジン配信を提供する。
//
// API prefix は static file より先に routing し、未知 API を Frontend asset として返さない。
// Request body は有限長に制限し、JSON / SDP / candidate error を request 単位の 4xx に変換する。
type Server struct {
	sessions            SessionService
	offers              *offer.Registry
	frontendDir         string
	customCharactersDir string
	translator          translate.Resolver
	lipSyncSource       string
	layout              config.RecognizerLayout
	gpuNotifier         GPUActivityNotifier
	iceServers          []iceServerResponse
	logger              *slog.Logger
	state               *ProcessState
	recorder            observability.Recorder
	metrics             http.Handler
	authHandler         http.Handler
	authenticator       SessionAuthenticator
	diagnosticRate      diagnosticRate
	mutationHook        func()
}

func (s *Server) afterMutation() {
	if s.mutationHook != nil {
		s.mutationHook()
	}
}

// Options は起動時の配置、状態確認、観測先、認証ハンドラを渡す。配置のゼロ値は現行の両モードを提供する。
type Options struct {
	Translator          translate.Resolver
	AudioLipSync        bool
	RecognizerLayout    config.RecognizerLayout
	GPUNotifier         GPUActivityNotifier
	State               *ProcessState
	Recorder            observability.Recorder
	Metrics             http.Handler
	AuthHandler         http.Handler
	Authenticator       SessionAuthenticator
	CustomCharactersDir string
}

// New は signaling handler、initial Offer registry、session dependencyを固定する。
//
// frontendDir の存在確認は config.Load の起動時境界で完了済みである。New は listener を開かず、
// caller が Handler を http.Server へ渡すまで外部副作用を持たない。candidate gatheringのownerと
// timeoutはoffer.Registryがプロセス生存期間内で所有する。
func New(
	sessions SessionService,
	offers *offer.Registry,
	frontendDir string,
	stunURL string,
	logger *slog.Logger,
	options ...Options,
) *Server {
	iceServers := make([]iceServerResponse, 0)
	if stunURL != "" {
		iceServers = []iceServerResponse{{URLs: stunURL}}
	}
	state := NewProcessState()
	state.MarkReady()
	var recorder observability.Recorder
	var metrics http.Handler
	var authHandler http.Handler
	var authenticator SessionAuthenticator
	var translator translate.Resolver
	lipSyncSource := "mora"
	var layout config.RecognizerLayout
	var gpuNotifier GPUActivityNotifier
	var customCharactersDir string
	if len(options) > 0 {
		if options[0].State != nil {
			state = options[0].State
		}
		translator = options[0].Translator
		if options[0].AudioLipSync {
			lipSyncSource = "audio"
		}
		layout = options[0].RecognizerLayout
		gpuNotifier = options[0].GPUNotifier
		recorder = options[0].Recorder
		metrics = options[0].Metrics
		authHandler = options[0].AuthHandler
		authenticator = options[0].Authenticator
		customCharactersDir = options[0].CustomCharactersDir
	}
	return &Server{
		sessions:            sessions,
		offers:              offers,
		frontendDir:         frontendDir,
		customCharactersDir: customCharactersDir,
		iceServers:          iceServers,
		lipSyncSource:       lipSyncSource,
		layout:              layout,
		translator:          translator,
		gpuNotifier:         gpuNotifier,
		logger:              logger,
		state:               state,
		recorder:            recorder,
		metrics:             metrics,
		authHandler:         authHandler,
		authenticator:       authenticator,
	}
}

// Handler は API precedence を保った http.Handler を構築する。
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(configPath, s.handleConfig)
	mux.HandleFunc(diagnosticsPath, s.handleDiagnostics)
	mux.HandleFunc(offerPath, s.handleOffer)
	mux.HandleFunc(candidatePath, s.handleCandidate)
	mux.HandleFunc(statusesPath, s.handleStatuses)
	mux.HandleFunc(livenessPath, s.handleLive)
	mux.HandleFunc(readinessPath, s.handleReady)
	if s.metrics != nil {
		mux.Handle(metricsPath, s.metrics)
	}
	mux.HandleFunc(apiPrefix, func(writer http.ResponseWriter, _ *http.Request) {
		writeError(writer, http.StatusNotFound, "API endpoint not found.")
	})
	// 大きなモデル・音声素材は応答全体を保持せず、標準FileServerで逐次配信する。
	routes := http.NewServeMux()
	routes.Handle(apiPrefix, s.recoverHTTP(mux))
	if s.authHandler != nil {
		routes.Handle("/api/v1/auth/", s.recoverHTTP(s.authHandler))
		routes.Handle("/api/v1/admin/", s.recoverHTTP(s.authHandler))
	}
	routes.Handle("/health/", s.recoverHTTP(mux))
	routes.Handle(metricsPath, s.recoverHTTP(mux))
	frontendFiles := http.FileServer(http.Dir(s.frontendDir))
	if s.customCharactersDir != "" {
		routes.Handle("/characters/default.vrm", staticvrm.NewDefaultVRMHandler(s.customCharactersDir, frontendFiles))
	}
	routes.Handle("/", frontendFiles)
	// 観測処理を最外層の応答確定担当にする。recoverHTTPは正常応答またはpanic時の500を確定してから戻るため、
	// 各シグナリング要求は最終状態と所要時間を必ず1回だけ記録する。
	return s.observeHTTP(routes)
}
