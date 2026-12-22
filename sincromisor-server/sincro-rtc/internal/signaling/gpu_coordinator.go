package signaling

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/discovery"
)

const (
	defaultGPUHintTimeout        = 2 * time.Second
	defaultGPUHintMaxConcurrency = 8
	maxGPUHintDrainBytes         = 4 << 10
)

// GPUActivityNotifier は初期WebRTC Offer受理時に下流GPUサービスへ先読み・退避ヒントを送る境界である。
// Offer応答を待たせない非同期ベストエフォート通知であり、失敗してもWebRTC接続へ波及させない。
type GPUActivityNotifier interface {
	NotifyOfferAccepted(talkMode string)
}

// TranslatorOriginResolver は翻訳サービスのHTTPオリジン解決契約を表す。
type TranslatorOriginResolver interface {
	ResolveHTTPOrigin(ctx context.Context) (string, error)
}

// GPUCoordinatorConfig は下流GPUヒント送信の依存と同時実行・タイムアウト上限を束ねる。
type GPUCoordinatorConfig struct {
	Layout         config.RecognizerLayout
	Recognizer     discovery.Resolver
	Translator     TranslatorOriginResolver
	HTTPClient     *http.Client
	RequestTimeout time.Duration
	MaxConcurrency int
	Logger         *slog.Logger
}

type gpuHintTarget string

const (
	gpuTargetRecognizer gpuHintTarget = "SpeechRecognizer"
	gpuTargetTranslator gpuHintTarget = "SpeechTranslator"
)

type gpuHintRequest struct {
	target gpuHintTarget
	action string
}

// GPUCoordinator は初期Offerのtalk_modeに応じて下流GPUサービスへprewarm/offloadヒントを非同期送信する。
//
// 送信は同時実行数上限と短いHTTPタイムアウトで保護し、終了時はCancel/Closeで進行中の要求を中断・回収する。
type GPUCoordinator struct {
	layout     config.RecognizerLayout
	recognizer discovery.Resolver
	translator TranslatorOriginResolver
	client     *http.Client
	timeout    time.Duration
	logger     *slog.Logger

	// reason: Offer応答後に独立実行する非同期GPUヒント要求をClose時に一括中断するルートコンテキスト / 解消条件: 起動時に生成した専用ワーカーへ移管した場合
	baseCtx context.Context
	cancel  context.CancelFunc
	sem     chan struct{}

	// mu は closed 判定と wg.Add(1) を保護し、Close時の wg.Wait() とのデータ競合を防ぐ。
	mu     sync.Mutex
	closed bool
	wg     sync.WaitGroup
}

// NewGPUCoordinator はリダイレクトを拒否する専用HTTPクライアントと境界付きワーカーを構成する。
func NewGPUCoordinator(cfg GPUCoordinatorConfig) *GPUCoordinator {
	timeout := cfg.RequestTimeout
	if timeout <= 0 {
		timeout = defaultGPUHintTimeout
	}
	maxConcurrency := cfg.MaxConcurrency
	if maxConcurrency <= 0 {
		maxConcurrency = defaultGPUHintMaxConcurrency
	}
	var client *http.Client
	if cfg.HTTPClient == nil {
		client = &http.Client{}
	} else {
		copied := *cfg.HTTPClient
		client = &copied
	}
	// 内部サービスへの通知で別オリジンへのリダイレクト追従を許可しない。
	client.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	baseCtx, cancel := context.WithCancel(context.Background())
	return &GPUCoordinator{
		layout:     cfg.Layout,
		recognizer: cfg.Recognizer,
		translator: cfg.Translator,
		client:     client,
		timeout:    timeout,
		logger:     logger,
		baseCtx:    baseCtx,
		cancel:     cancel,
		sem:        make(chan struct{}, maxConcurrency),
	}
}

// NotifyOfferAccepted は受理済み初期Offerのtalk_modeに応じた先読み復帰・協調退避を非同期投入する。
func (c *GPUCoordinator) NotifyOfferAccepted(talkMode string) {
	if c == nil {
		return
	}
	hints := c.planHints(talkMode)
	for _, hint := range hints {
		c.dispatch(hint)
	}
}

// Cancel は進行中のヒントHTTP要求を直ちに取り消す。
func (c *GPUCoordinator) Cancel() {
	if c == nil {
		return
	}
	c.cancel()
}

// Close は新規投入を止め、進行中のヒント送信をキャンセルして完了または期限まで待機する。
func (c *GPUCoordinator) Close(ctx context.Context) error {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	c.closed = true
	c.mu.Unlock()
	c.cancel()

	done := make(chan struct{})
	go func() {
		c.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *GPUCoordinator) planHints(talkMode string) []gpuHintRequest {
	usesGPURecognizer := c.layout.RecognizerFor("chat") == string(gpuTargetRecognizer) ||
		c.layout.RecognizerFor("sincro") == string(gpuTargetRecognizer)
	switch talkMode {
	case "chat", "sincro":
		hints := make([]gpuHintRequest, 0, 2)
		if c.recognizer != nil && c.layout.RecognizerFor(talkMode) == string(gpuTargetRecognizer) {
			hints = append(hints, gpuHintRequest{target: gpuTargetRecognizer, action: "prewarm"})
		}
		if c.translator != nil {
			hints = append(hints, gpuHintRequest{target: gpuTargetTranslator, action: "offload"})
		}
		return hints
	case "translate":
		hints := make([]gpuHintRequest, 0, 2)
		if c.translator != nil {
			hints = append(hints, gpuHintRequest{target: gpuTargetTranslator, action: "prewarm"})
		}
		if c.recognizer != nil && usesGPURecognizer {
			hints = append(hints, gpuHintRequest{target: gpuTargetRecognizer, action: "offload"})
		}
		return hints
	default:
		return nil
	}
}

func (c *GPUCoordinator) dispatch(hint gpuHintRequest) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	select {
	case c.sem <- struct{}{}:
	default:
		// 同時実行枠が満杯のときは古い通信やOffer応答を阻害せずヒントを間引く。
		c.mu.Unlock()
		return
	}
	c.wg.Add(1)
	c.mu.Unlock()

	go func() {
		defer func() {
			<-c.sem
			c.wg.Done()
		}()
		c.sendHint(hint)
	}()
}

func (c *GPUCoordinator) sendHint(hint gpuHintRequest) {
	reqCtx, cancel := context.WithTimeout(c.baseCtx, c.timeout)
	defer cancel()

	targetURL, ok := c.resolveHintURL(reqCtx, hint)
	if !ok {
		return
	}
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, targetURL, nil)
	if err != nil {
		return
	}
	resp, err := c.client.Do(req)
	if err != nil {
		c.logger.Debug("downstream GPU hint skipped",
			"event", "downstream_gpu_hint",
			"peer", string(hint.target),
			"action", hint.action,
			"outcome", "failed",
		)
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxGPUHintDrainBytes))
	_ = resp.Body.Close()

	outcome := "success"
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		outcome = "http_error"
	}
	c.logger.Debug("downstream GPU hint sent",
		"event", "downstream_gpu_hint",
		"peer", string(hint.target),
		"action", hint.action,
		"outcome", outcome,
	)
}

func (c *GPUCoordinator) resolveHintURL(ctx context.Context, hint gpuHintRequest) (string, bool) {
	switch hint.target {
	case gpuTargetRecognizer:
		if c.recognizer == nil {
			return "", false
		}
		ep, err := c.recognizer.Resolve(ctx, discovery.ServiceRecognizer)
		if err != nil || ep.Host == "" || ep.Port == 0 {
			return "", false
		}
		// Consul有効時に正常インスタンスが無い場合の共通フォールバック先へは誤送信しない。
		if ep.Source != discovery.EndpointSourceConsul && ep.FallbackReason != discovery.FallbackReasonConsulDisabled {
			return "", false
		}
		return fmt.Sprintf("http://%s/api/v1/SpeechRecognizer/%s", net.JoinHostPort(ep.Host, fmt.Sprint(ep.Port)), hint.action), true
	case gpuTargetTranslator:
		if c.translator == nil {
			return "", false
		}
		origin, err := c.translator.ResolveHTTPOrigin(ctx)
		if err != nil || origin == "" {
			return "", false
		}
		return fmt.Sprintf("%s/api/v1/SpeechTranslator/%s", origin, hint.action), true
	default:
		return "", false
	}
}
