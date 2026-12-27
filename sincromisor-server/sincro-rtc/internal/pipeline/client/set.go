package client

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/discovery"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// ExtractorConnection はCoordinatorから使うExtractorの接続境界である。
type ExtractorConnection interface {
	SendPCM(context.Context, []byte) error
	Results() <-chan protocol.ExtractorResult
	Events() <-chan Event
}

// RecognizerConnection はCoordinatorから使うRecognizerの接続境界である。
type RecognizerConnection interface {
	SendExtraction(context.Context, protocol.ExtractorResult) error
	Results() <-chan protocol.RecognizerResult
	Events() <-chan Event
}

// ProcessorConnection はCoordinatorから使うProcessorの接続境界である。
type ProcessorConnection interface {
	SendRequest(context.Context, protocol.ProcessorRequest) error
	SendCancel(context.Context, protocol.PipelineCancelControl) error
	SendCommit(context.Context, protocol.PipelineCommitControl) error
	Results() <-chan protocol.ProcessorResult
	Events() <-chan Event
}

// SynthesizerConnection はCoordinatorから使うSynthesizerの接続境界である。
type SynthesizerConnection interface {
	SendResult(context.Context, protocol.ProcessorResult) error
	SendCancel(context.Context, protocol.PipelineCancelControl) error
	Results() <-chan protocol.SynthesizerChunk
	Events() <-chan Event
}

// Set は公開前または公開済みの4接続を1組として所有する。
//
// Activateが公開の線形化点である。構築中にterminal eventを観測するとActivateは失敗し、
// 公開後は各eventを一度だけ通知する。
type Set interface {
	Extractor() ExtractorConnection
	Recognizer() RecognizerConnection
	Processor() ProcessorConnection
	Synthesizer() SynthesizerConnection
	Activate(func(Event)) error
	Close() error
}

// SetFactory は接続試行ごとに新しい4サービスの接続を作る。
// 最初の発話IDと最初の送信前の通番は調停器が指定する。接続失敗時も指定値を消費しない。
type SetFactory interface {
	Connect(ctx context.Context, sessionID, talkMode string, startSpeechID, sequenceOffset int64) (Set, error)
}

// SetFactoryOptions は本番用SetFactoryの依存と接続設定をまとめる。
// ExtractorSilenceのゼロ値は既定値（chat=800ms, sincro=600ms）として扱う。
type SetFactoryOptions struct {
	Layout           config.RecognizerLayout
	ExtractorSilence config.ExtractorSilenceConfig
	Resolver         discovery.Resolver
	Logger           *slog.Logger
	Now              func() time.Time
}

// NewSetFactory は本番用factoryを作る。resolverはserviceごとに異なるendpointを選択でき、
// layoutは新規・再接続に共通の認識器割当、ExtractorSilenceは発話終端の初回判定待ち時間、
// nowはExtractor初期化に用いる。
func NewSetFactory(opts SetFactoryOptions) (SetFactory, error) {
	if opts.Resolver == nil || opts.Logger == nil || opts.Now == nil {
		return nil, errors.New("pipeline client set dependencies must not be nil")
	}
	if opts.ExtractorSilence.ChatMS != 0 {
		if err := config.ValidateExtractorMaxSilenceMS(opts.ExtractorSilence.ChatMS); err != nil {
			return nil, err
		}
	}
	if opts.ExtractorSilence.SincroMS != 0 {
		if err := config.ValidateExtractorMaxSilenceMS(opts.ExtractorSilence.SincroMS); err != nil {
			return nil, err
		}
	}
	return &setFactory{
		layout:           opts.Layout,
		extractorSilence: opts.ExtractorSilence,
		resolver:         opts.Resolver,
		logger:           opts.Logger,
		now:              opts.Now,
	}, nil
}

type setFactory struct {
	layout           config.RecognizerLayout
	extractorSilence config.ExtractorSilenceConfig
	resolver         discovery.Resolver
	logger           *slog.Logger
	now              func() time.Time
}

type connectionSet struct {
	extractor  *Extractor
	recognizer *Recognizer
	processor  *Processor
	synth      *Synthesizer

	mu        sync.Mutex
	published bool
	pending   *Event
	handler   func(Event)
	closed    bool
	wg        sync.WaitGroup
	cancel    context.CancelFunc
	closeOnce sync.Once
	closeDone chan struct{}
	closeErr  error
}
