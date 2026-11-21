package client

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestProcessorKeepaliveIgnoresTimeoutDuringResultDelivery(t *testing.T) {
	pings := make(chan string, 16)
	var reply atomic.Bool
	peer := make(chan *websocket.Conn, 1)
	server, endpoint := websocketServerWithOptions(t, &websocket.AcceptOptions{
		OnPingReceived: func(_ context.Context, payload []byte) bool {
			select {
			case pings <- string(payload):
			default:
			}
			return reply.Load()
		},
	}, func(ctx context.Context, conn *websocket.Conn, _ *http.Request) {
		peer <- conn
		waitForPeerClose(ctx, conn)
	})
	defer server.Close()

	processor, err := NewProcessor(testConfig("chat"), fakeResolver{endpoint: endpoint}, testLogger())
	if err != nil {
		t.Fatal(err)
	}
	const timeout = 100 * time.Millisecond
	processor.keepalive.interval = 20 * time.Millisecond
	processor.keepalive.timeout = timeout
	deliveryStarted := make(chan struct{}, 1)
	decode := processor.decode
	processor.decode = func(ctx context.Context, payload []byte) error {
		deliveryStarted <- struct{}{}
		return decode(ctx, payload)
	}

	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer func() {
		cancel()
		_ = processor.Close()
	}()
	if err := processor.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	conn := receive(t, peer)
	first := receive(t, pings)
	payload := fixture(t, "text_processor_result.msgpack")
	if err := conn.Write(ctx, websocket.MessageBinary, payload); err != nil {
		t.Fatal(err)
	}
	receive(t, deliveryStarted)

	// 旧Pingが飛んだ後に配送が止まるよう、結果の受信を長い再生待ち相当の間だけ保留する。
	requireNoProcessorTerminal(t, processor, 2*timeout)
	select {
	case ping := <-pings:
		t.Fatalf("Ping sent while waiting for result delivery: %q", ping)
	default:
	}
	reply.Store(true)
	if result := receive(t, processor.Results()); result.SessionID != "fixture-session" {
		t.Fatalf("first result SessionID = %q", result.SessionID)
	}
	if ping := receive(t, pings); ping == first {
		t.Fatal("keepalive reused the expired Ping")
	}
	requireNoProcessorTerminal(t, processor, 2*timeout)
	if err := conn.Write(ctx, websocket.MessageBinary, payload); err != nil {
		t.Fatal(err)
	}
	if result := receive(t, processor.Results()); result.SessionID != "fixture-session" {
		t.Fatalf("second result SessionID = %q", result.SessionID)
	}
}

func TestProcessorKeepaliveSilentPeerAndShutdown(t *testing.T) {
	for _, outcome := range []string{"timeout", "parent_cancellation", "explicit_close"} {
		t.Run(outcome, func(t *testing.T) {
			pingReceived := make(chan struct{}, 1)
			server, endpoint := websocketServerWithOptions(t, &websocket.AcceptOptions{
				OnPingReceived: func(context.Context, []byte) bool {
					select {
					case pingReceived <- struct{}{}:
					default:
					}
					return false
				},
			}, func(ctx context.Context, conn *websocket.Conn, _ *http.Request) {
				waitForPeerClose(ctx, conn)
			})
			defer server.Close()

			processor, err := NewProcessor(testConfig("chat"), fakeResolver{endpoint: endpoint}, testLogger())
			if err != nil {
				t.Fatal(err)
			}
			processor.keepalive.interval = 20 * time.Millisecond
			processor.keepalive.timeout = 100 * time.Millisecond
			if outcome != "timeout" {
				// 監視が期限満了を待たず接続終了に追従することを確かめる。
				processor.keepalive.timeout = 5 * time.Second
			}
			ctx, cancel := context.WithCancel(t.Context())
			defer func() {
				cancel()
				_ = processor.Close()
			}()
			if err := processor.Connect(ctx); err != nil {
				t.Fatal(err)
			}
			receive(t, pingReceived)
			switch outcome {
			case "timeout":
				event := receive(t, processor.Events())
				if event.Service != ServiceProcessor || event.Kind != EventReadFailed ||
					event.Operation != "keepalive" || !errors.Is(event.Err, context.DeadlineExceeded) {
					t.Fatalf("keepalive terminal event = %+v", event)
				}
			case "parent_cancellation":
				cancel()
			case "explicit_close":
				if err := processor.Close(); err != nil {
					t.Fatal(err)
				}
			}
			waitProcessorClosed(t, processor)
		})
	}
}

func waitProcessorClosed(t *testing.T, processor *Processor) {
	t.Helper()
	select {
	case _, ok := <-processor.Events():
		if ok {
			t.Fatal("unexpected event after connection shutdown")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("processor keepalive did not stop")
	}
	if _, ok := <-processor.Results(); ok {
		t.Fatal("unexpected result after connection shutdown")
	}
}

func requireNoProcessorTerminal(t *testing.T, processor *Processor, duration time.Duration) {
	t.Helper()
	select {
	case event, ok := <-processor.Events():
		t.Fatalf("unexpected keepalive outcome while connection should stay open: %+v, open=%v", event, ok)
	case <-time.After(duration):
	}
}
