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
	Results() <-chan protocol.ProcessorResult
	Events() <-chan Event
}

// SynthesizerConnection はCoordinatorから使うSynthesizerの接続境界である。
type SynthesizerConnection interface {
	SendResult(context.Context, protocol.ProcessorResult) error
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

// NewSetFactory は本番用factoryを作る。resolverはserviceごとに異なるendpointを選択でき、
// layoutは新規・再接続に共通の認識器割当、nowはExtractor初期化に用いる。
func NewSetFactory(layout config.RecognizerLayout, resolver discovery.Resolver, logger *slog.Logger, now func() time.Time) (SetFactory, error) {
	if resolver == nil || logger == nil || now == nil {
		return nil, errors.New("pipeline client set dependencies must not be nil")
	}
	return &setFactory{layout: layout, resolver: resolver, logger: logger, now: now}, nil
}

type setFactory struct {
	layout   config.RecognizerLayout
	resolver discovery.Resolver
	logger   *slog.Logger
	now      func() time.Time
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
