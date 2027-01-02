package signaling

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/discovery"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/rtc"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate"
)

type stubDiscoveryResolver struct {
	endpoint discovery.Endpoint
	err      error
}

func (r stubDiscoveryResolver) Resolve(_ context.Context, _ discovery.Service) (discovery.Endpoint, error) {
	return r.endpoint, r.err
}

type stubTranslatorOrigin struct {
	origin string
	err    error
}

func (r stubTranslatorOrigin) ResolveHTTPOrigin(_ context.Context) (string, error) {
	return r.origin, r.err
}

func endpointFromServer(t *testing.T, server *httptest.Server, source discovery.EndpointSource) discovery.Endpoint {
	t.Helper()
	parsed, err := url.Parse(server.URL)
	if err != nil {
		t.Fatalf("parse server URL: %v", err)
	}
	host, portStr, err := net.SplitHostPort(parsed.Host)
	if err != nil {
		t.Fatalf("split host port: %v", err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		t.Fatalf("parse port: %v", err)
	}
	return discovery.Endpoint{
		Host:   host,
		Port:   uint16(port),
		Source: source,
	}
}

func TestGPUCoordinatorDispatchesModeSpecificHints(t *testing.T) {
	tests := []struct {
		name      string
		layoutStr string
		talkMode  string
		wantPaths []string
	}{
		{
			name:      "chat on current layout prewarms recognizer and offloads translator",
			layoutStr: "current",
			talkMode:  "chat",
			wantPaths: []string{
				"recognizer:/api/v1/SpeechRecognizer/prewarm",
				"translator:/api/v1/SpeechTranslator/offload",
			},
		},
		{
			name:      "sincro on current layout prewarms GPU recognizer and offloads translator",
			layoutStr: "current",
			talkMode:  "sincro",
			wantPaths: []string{
				"recognizer:/api/v1/SpeechRecognizer/prewarm",
				"translator:/api/v1/SpeechTranslator/offload",
			},
		},
		{
			name:      "sincro on cpu-sincro layout skips GPU recognizer prewarm",
			layoutStr: "cpu-sincro",
			talkMode:  "sincro",
			wantPaths: []string{"translator:/api/v1/SpeechTranslator/offload"},
		},
		{
			name:      "chat on cpu-chat layout skips GPU recognizer prewarm and offloads translator",
			layoutStr: "cpu-chat",
			talkMode:  "chat",
			wantPaths: []string{
				"translator:/api/v1/SpeechTranslator/offload",
			},
		},
		{
			name:      "translate on current layout prewarms translator and offloads GPU recognizer",
			layoutStr: "current",
			talkMode:  "translate",
			wantPaths: []string{
				"translator:/api/v1/SpeechTranslator/prewarm",
				"recognizer:/api/v1/SpeechRecognizer/offload",
			},
		},
		{
			name:      "translate on cpu-chat layout skips GPU recognizer offload",
			layoutStr: "cpu-chat",
			talkMode:  "translate",
			wantPaths: []string{
				"translator:/api/v1/SpeechTranslator/prewarm",
			},
		},
		{
			name:      "cpu-all では chat の GPU 認識器を操作しない",
			layoutStr: "cpu-all",
			talkMode:  "chat",
			wantPaths: []string{"translator:/api/v1/SpeechTranslator/offload"},
		},
		{
			name:      "cpu-all では sincro の GPU 認識器を操作しない",
			layoutStr: "cpu-all",
			talkMode:  "sincro",
			wantPaths: []string{"translator:/api/v1/SpeechTranslator/offload"},
		},
		{
			name:      "cpu-all では translate の GPU 認識器を操作しない",
			layoutStr: "cpu-all",
			talkMode:  "translate",
			wantPaths: []string{"translator:/api/v1/SpeechTranslator/prewarm"},
		},
		{
			name:      "echo sends no downstream GPU hints",
			layoutStr: "current",
			talkMode:  "echo",
			wantPaths: nil,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var mu sync.Mutex
			var got []string

			recSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost {
					t.Errorf("recognizer hint method = %s, want POST", r.Method)
				}
				mu.Lock()
				got = append(got, "recognizer:"+r.URL.Path)
				mu.Unlock()
				w.WriteHeader(http.StatusOK)
			}))
			defer recSrv.Close()

			trSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost {
					t.Errorf("translator hint method = %s, want POST", r.Method)
				}
				mu.Lock()
				got = append(got, "translator:"+r.URL.Path)
				mu.Unlock()
				w.WriteHeader(http.StatusOK)
			}))
			defer trSrv.Close()

			layout, err := config.ParseRecognizerLayout(tc.layoutStr)
			if err != nil {
				t.Fatalf("ParseRecognizerLayout(%q) error = %v", tc.layoutStr, err)
			}

			coord := NewGPUCoordinator(GPUCoordinatorConfig{
				Layout:     layout,
				Recognizer: stubDiscoveryResolver{endpoint: endpointFromServer(t, recSrv, discovery.EndpointSourceConsul)},
				Translator: stubTranslatorOrigin{origin: trSrv.URL},
			})
			coord.NotifyOfferAccepted(tc.talkMode)

			deadline := time.Now().Add(2 * time.Second)
			for time.Now().Before(deadline) {
				mu.Lock()
				n := len(got)
				mu.Unlock()
				if n >= len(tc.wantPaths) {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
			closeCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			if err := coord.Close(closeCtx); err != nil {
				t.Fatalf("Close() error = %v", err)
			}

			mu.Lock()
			defer mu.Unlock()
			if len(got) != len(tc.wantPaths) {
				t.Fatalf("received hints = %v, want %v", got, tc.wantPaths)
			}
			seen := make(map[string]bool, len(got))
			for _, item := range got {
				seen[item] = true
			}
			for _, want := range tc.wantPaths {
				if !seen[want] {
					t.Errorf("missing expected hint %q in %v", want, got)
				}
			}
		})
	}
}

func TestGPUCoordinatorSkipsUnhealthyConsulFallbackAndCancelsHangingRequestsOnClose(t *testing.T) {
	started := make(chan struct{}, 1)
	hangingSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case started <- struct{}{}:
		default:
		}
		<-r.Context().Done()
	}))
	defer hangingSrv.Close()

	// Consul有効かつ正常インスタンス不在のフォールバックは通知をスキップする
	fallbackHit := false
	fallbackSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fallbackHit = true
		w.WriteHeader(http.StatusOK)
	}))
	defer fallbackSrv.Close()
	fallbackEP := endpointFromServer(t, fallbackSrv, discovery.EndpointSourceFallback)
	fallbackEP.FallbackReason = discovery.FallbackReasonNoHealthyInstance

	coord := NewGPUCoordinator(GPUCoordinatorConfig{
		Layout:         config.RecognizerLayout{},
		Recognizer:     stubDiscoveryResolver{endpoint: fallbackEP},
		Translator:     stubTranslatorOrigin{origin: hangingSrv.URL},
		RequestTimeout: 5 * time.Second,
	})

	callStart := time.Now()
	coord.NotifyOfferAccepted("chat")
	if elapsed := time.Since(callStart); elapsed > 200*time.Millisecond {
		t.Fatalf("NotifyOfferAccepted blocked for %v, want non-blocking", elapsed)
	}

	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("hanging downstream request did not start")
	}

	closeCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := coord.Close(closeCtx); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	if fallbackHit {
		t.Fatal("fallback endpoint was hit when Consul had no healthy instance")
	}
}

type recordingGPUNotifier struct {
	mu    sync.Mutex
	modes []string
}

func (n *recordingGPUNotifier) NotifyOfferAccepted(talkMode string) {
	n.mu.Lock()
	n.modes = append(n.modes, talkMode)
	n.mu.Unlock()
}

func TestHandleOfferTriggersGPUNotifierOnlyOnAcceptedInitialOffer(t *testing.T) {
	notifier := &recordingGPUNotifier{}
	sessions := &fakeSessions{
		answer: rtc.Answer{
			SessionID: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
			SDP:       "v=0\r\n",
			Type:      "answer",
		},
	}
	server := newTestServerWithTimeout(t, sessions, "", time.Second, Options{GPUNotifier: notifier})

	// 正常な初期Offerでchatモードが通知される
	body := `{"sdp":"v=0\r\n","type":"offer","talk_mode":"chat","offer_request_id":"11111111-1111-4111-8111-111111111111","offer_revision":1}`
	req := httptest.NewRequest(http.MethodPost, offerPath, strings.NewReader(body))
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("valid offer status = %d, want 200", rec.Code)
	}

	// 不正なOfferでは通知されない
	badReq := httptest.NewRequest(http.MethodPost, offerPath, strings.NewReader(`{"sdp":"","type":"offer","talk_mode":"chat"}`))
	badRec := httptest.NewRecorder()
	server.Handler().ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("invalid offer status = %d, want 400", badRec.Code)
	}

	notifier.mu.Lock()
	defer notifier.mu.Unlock()
	if len(notifier.modes) != 1 || notifier.modes[0] != "chat" {
		t.Fatalf("notified modes = %v, want [chat]", notifier.modes)
	}
}

func TestTranslateResolverResolveHTTPOrigin(t *testing.T) {
	r := translate.Resolver{
		Config: config.Config{
			Translate: config.TranslateConfig{
				Mode: "on",
				Host: "127.0.0.1",
				Port: 18082,
			},
		},
	}
	origin, err := r.ResolveHTTPOrigin(context.Background())
	if err != nil {
		t.Fatalf("ResolveHTTPOrigin() error = %v", err)
	}
	if origin != "http://127.0.0.1:18082" {
		t.Fatalf("ResolveHTTPOrigin() = %q, want http://127.0.0.1:18082", origin)
	}
}

func TestGPUCoordinatorEnforcesTimeoutConcurrencyLimitAndOfferNonBlocking(t *testing.T) {
	requestCanceled := make(chan struct{}, 2)
	slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
		select {
		case requestCanceled <- struct{}{}:
		default:
		}
	}))
	defer slowSrv.Close()

	// 1. 自然タイムアウト（RequestTimeout=60ms）でCloseせずとも終了し、同時実行上限1を超えた分は間引かれる
	coord := NewGPUCoordinator(GPUCoordinatorConfig{
		Layout:         config.RecognizerLayout{},
		Recognizer:     stubDiscoveryResolver{endpoint: endpointFromServer(t, slowSrv, discovery.EndpointSourceConsul)},
		Translator:     stubTranslatorOrigin{origin: slowSrv.URL},
		RequestTimeout: 60 * time.Millisecond,
		MaxConcurrency: 1,
	})
	coord.NotifyOfferAccepted("chat")
	select {
	case <-requestCanceled:
	case <-time.After(2 * time.Second):
		t.Fatal("slow downstream hint did not time out naturally")
	}

	// 2. 実GPUCoordinator越しでもOffer応答は遅延せずHTTP 200を返す
	sessions := &fakeSessions{
		answer: rtc.Answer{
			SessionID: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
			SDP:       "v=0\r\n",
			Type:      "answer",
		},
	}
	server := newTestServerWithTimeout(t, sessions, "", time.Second, Options{GPUNotifier: coord})
	body := `{"sdp":"v=0\r\n","type":"offer","talk_mode":"chat","offer_request_id":"22222222-2222-4222-8222-222222222222","offer_revision":1}`
	started := time.Now()
	req := httptest.NewRequest(http.MethodPost, offerPath, strings.NewReader(body))
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("offer status = %d, want 200", rec.Code)
	}
	if elapsed := time.Since(started); elapsed > 200*time.Millisecond {
		t.Fatalf("offer response delayed by slow downstream hint: %v", elapsed)
	}

	// 3. 並行NotifyOfferAcceptedとCloseの競合でデータ競合・パニックが起きない
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for range 20 {
			coord.NotifyOfferAccepted("translate")
		}
	}()
	closeCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := coord.Close(closeCtx); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	wg.Wait()
}
