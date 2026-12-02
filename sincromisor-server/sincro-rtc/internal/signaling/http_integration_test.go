package signaling

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"runtime"
	"testing"
	"time"

	"github.com/oklog/ulid/v2"
	"github.com/pion/webrtc/v4"

	inputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/input"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/synthdecode"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/rtc"
)

func TestRealManagerRejectsMalformedSDPAndRemovesSession(t *testing.T) {
	manager := newRealTestManager(t, "")
	server := New(
		manager,
		newTestOfferRegistry(t, manager, time.Second),
		t.TempDir(),
		"",
		slog.New(slog.NewTextHandler(io.Discard, nil)),
	)
	response := performRequest(
		server.Handler(),
		http.MethodPost,
		offerPath,
		`{"sdp":"not-an-sdp","type":"offer","talk_mode":"chat","offer_request_id":"89d1558a-d077-4620-9037-ca5bc608d42a","offer_revision":1}`,
	)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; body=%s", response.Code, response.Body.String())
	}
	waitForRegistryCount(t, manager, 0)
}

func TestRealManagerAcceptsLegacyInitialOffer(t *testing.T) {
	manager := newRealTestManager(t, "")
	t.Cleanup(func() {
		if err := manager.CloseAll(closeContext(t), "test_teardown"); err != nil {
			t.Errorf("CloseAll(test_teardown) error = %v", err)
		}
	})
	server := New(
		manager,
		newTestOfferRegistry(t, manager, time.Second),
		t.TempDir(),
		"",
		slog.New(slog.NewTextHandler(io.Discard, nil)),
	)
	response := performRequest(
		server.Handler(),
		http.MethodPost,
		offerPath,
		`{"sdp":`+quoteJSON(t, newRealBrowserOffer(t))+`,"type":"offer","talk_mode":"chat"}`,
	)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", response.Code, response.Body.String())
	}
	var answer rtc.Answer
	decodeResponse(t, response, &answer)
	assertLoopbackCandidates(t, answer.SDP)
	if _, err := ulid.ParseStrict(answer.SessionID); err != nil || answer.Revision != 1 {
		t.Fatalf("legacy answer identity = %q/%d", answer.SessionID, answer.Revision)
	}
}

func TestRealManagerRejectsMalformedNonNullCandidate(t *testing.T) {
	manager := newRealTestManager(t, "")
	t.Cleanup(func() {
		if err := manager.CloseAll(closeContext(t), "test_teardown"); err != nil {
			t.Errorf("CloseAll(test_teardown) error = %v", err)
		}
	})
	server := New(
		manager,
		newTestOfferRegistry(t, manager, time.Second),
		t.TempDir(),
		"",
		slog.New(slog.NewTextHandler(io.Discard, nil)),
	)
	sessionID := createRealManagerSession(t, server)
	body := `{"session_id":` + quoteJSON(t, sessionID) +
		`,"candidate":{"candidate":"not-a-candidate","sdpMid":"0","sdpMLineIndex":0}}`
	response := performRequest(server.Handler(), http.MethodPost, candidatePath, body)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400; body=%s", response.Code, response.Body.String())
	}
	if manager.Count() != 1 {
		t.Fatalf("malformed candidate changed active registry count = %d, want 1", manager.Count())
	}
	if err := manager.CloseAll(closeContext(t), "test_teardown"); err != nil {
		t.Fatalf("CloseAll(test_teardown) error = %v", err)
	}
	if manager.Count() != 0 {
		t.Fatalf("registry count after teardown = %d, want 0", manager.Count())
	}
}

func TestRealManagerGatherTimeoutReturns504AndRemovesSession(t *testing.T) {
	baseline := runtime.NumGoroutine()
	// 実際のSTUN送信まで進めてから時間切れにする。初期化の遅さによる504では成功扱いしない。
	blackhole, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = blackhole.Close() })
	stunURL := "stun:" + blackhole.LocalAddr().String()
	manager := newRealTestManager(t, stunURL)
	offers := newTestOfferRegistry(t, manager, time.Second)
	server := New(
		manager,
		offers,
		t.TempDir(),
		stunURL,
		slog.New(slog.NewTextHandler(io.Discard, nil)),
	)
	offer := newRealBrowserOffer(t)
	response := performRequest(
		server.Handler(),
		http.MethodPost,
		offerPath,
		`{"sdp":`+quoteJSON(t, offer)+`,"type":"offer","talk_mode":"chat","offer_request_id":"3b346d93-c8f1-4368-b788-735f64c18b8a","offer_revision":1}`,
	)
	if response.Code != http.StatusGatewayTimeout {
		t.Fatalf("status = %d, want 504; body=%s", response.Code, response.Body.String())
	}
	if err := blackhole.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := blackhole.ReadFrom(make([]byte, 1500)); err != nil {
		t.Fatalf("no STUN request before gather timeout: %v", err)
	}
	waitForRegistryCount(t, manager, 0)
	waitForSignalingCondition(t, 3*time.Second, func() bool {
		return runtime.NumGoroutine() <= baseline+3
	})
}

// newRealTestManager は実Managerの通信をテスト用APIへ閉じ込め、ネットワーク列挙をOffer期限の外で済ませる。
func newRealTestManager(t *testing.T, stunURL string) *rtc.Manager {
	t.Helper()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager, err := rtc.NewManager(stunURL, rtc.ManagerConfig{
		API:             newSignalingTestAPI(t),
		PipelineFactory: signalingBlockingFactory{},
		InputObserver:   inputmedia.NewCounterObserver(),
		Clock:           rtc.SystemClock{},
		Logger:          logger,
		MaxSessions:     100,
		SynthDecoder:    signalingTestDecoder(t),
	})
	if err != nil {
		t.Fatalf("rtc.NewManager() error = %v", err)
	}
	return manager
}

func signalingTestDecoder(t *testing.T) *synthdecode.Decoder {
	t.Helper()
	decoder, err := synthdecode.NewDecoder("/test/ffmpeg", signalingNoopRunner{})
	if err != nil {
		t.Fatalf("synthdecode.NewDecoder() error = %v", err)
	}
	return decoder
}

type signalingNoopRunner struct{}

func (signalingNoopRunner) Run(
	context.Context,
	string,
	[]byte,
	int64,
	int64,
	...string,
) ([]byte, []byte, int, error) {
	return nil, nil, 0, nil
}

func closeContext(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	t.Cleanup(cancel)
	return ctx
}

type signalingBlockingFactory struct{}

func (signalingBlockingFactory) Connect(
	ctx context.Context,
	_, _ string,
	_, _ int64,
) (pipeline.ClientSet, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}

func createRealManagerSession(t *testing.T, server *Server) string {
	t.Helper()
	offer := newRealBrowserOffer(t)
	response := performRequest(
		server.Handler(),
		http.MethodPost,
		offerPath,
		`{"sdp":`+quoteJSON(t, offer)+`,"type":"offer","talk_mode":"chat","offer_request_id":"6445fb00-a22a-471d-ae4e-89d4509cf0e3","offer_revision":1}`,
	)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body=%s", response.Code, response.Body.String())
	}
	var answer rtc.Answer
	decodeResponse(t, response, &answer)
	assertLoopbackCandidates(t, answer.SDP)
	return answer.SessionID
}

// newRealBrowserOffer はサーバーと同じローカル候補を使い、収集失敗時もPeerConnectionを回収する。
func newRealBrowserOffer(t *testing.T) string {
	t.Helper()
	client, err := newSignalingTestAPI(t).NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatalf("NewPeerConnection() error = %v", err)
	}
	t.Cleanup(func() {
		if err := client.Close(); err != nil {
			t.Errorf("client.Close() error = %v", err)
		}
	})
	if _, err := client.AddTransceiverFromKind(
		webrtc.RTPCodecTypeAudio,
		webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly},
	); err != nil {
		t.Fatalf("AddTransceiverFromKind() error = %v", err)
	}
	offer, err := client.CreateOffer(nil)
	if err != nil {
		t.Fatalf("CreateOffer() error = %v", err)
	}
	gatherComplete := webrtc.GatheringCompletePromise(client)
	if err := client.SetLocalDescription(offer); err != nil {
		t.Fatalf("SetLocalDescription() error = %v", err)
	}
	select {
	case <-gatherComplete:
	case <-time.After(time.Second):
		t.Fatal("browser ICE gathering did not complete")
	}
	local := client.LocalDescription()
	if local == nil {
		_ = client.Close()
		t.Fatal("client local description is nil")
	}
	sdp := local.SDP
	assertLoopbackCandidates(t, sdp)
	if err := client.Close(); err != nil {
		t.Fatalf("client.Close() error = %v", err)
	}
	return sdp
}

func quoteJSON(t *testing.T, value string) string {
	t.Helper()
	encoded, err := json.Marshal(value)
	if err != nil {
		t.Fatalf("marshal JSON string: %v", err)
	}
	return string(encoded)
}

func waitForRegistryCount(t *testing.T, manager *rtc.Manager, want int) {
	t.Helper()
	timer := time.NewTimer(3 * time.Second)
	defer timer.Stop()
	ticker := time.NewTicker(time.Millisecond)
	defer ticker.Stop()
	for {
		if manager.Count() == want {
			return
		}
		select {
		case <-timer.C:
			t.Fatalf("registry count = %d, want %d", manager.Count(), want)
		case <-ticker.C:
		}
	}
}
