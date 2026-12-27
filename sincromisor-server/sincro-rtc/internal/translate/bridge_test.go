package translate

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate/protocol"
)

func TestBridgeUnexpectedDisconnect(t *testing.T) {
	for _, ready := range []bool{false, true} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			conn, err := websocket.Accept(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			defer conn.CloseNow()
			if _, _, err = conn.Read(r.Context()); err != nil {
				t.Error(err)
				return
			}
			if ready {
				data, _ := protocol.EncodeEvent(protocol.SpeechTranslatorEvent{EventType: "ready", Sequence: 1})
				if err = conn.Write(r.Context(), websocket.MessageBinary, data); err != nil {
					t.Error(err)
				}
			}
		}))
		u, _ := url.Parse(server.URL)
		host, port, _ := net.SplitHostPort(u.Host)
		n, _ := strconv.Atoi(port)
		bridge := NewBridge(Resolver{config.Config{Translate: config.TranslateConfig{Mode: "on", Host: host, Port: uint(n)}}}, "test", Settings{Direction: "ja2en", VoicePreset: "self"})
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		err := bridge.Run(ctx, func(protocol.SpeechTranslatorEvent) error { return nil })
		cancel()
		server.Close()
		want := "translator_unavailable"
		if ready {
			want = "engine_error"
		}
		if err == nil || err.Error() != want {
			t.Fatalf("disconnect %v: %v", ready, err)
		}
	}
}

func TestBridgeInputFIFO(t *testing.T) {
	bridge := NewBridge(Resolver{}, "test", Settings{})
	for i := 0; i < 30; i++ {
		if err := bridge.Submit([]byte{byte(i), 0}); err != nil {
			t.Fatal(err)
		}
	}
	if len(bridge.input) != 25 || (<-bridge.input)[0] != 5 {
		t.Fatal("oldest input not dropped")
	}
	bridge.Finish()
	bridge.Finish()
	if err := bridge.Submit([]byte{0, 0}); err != nil || len(bridge.input) != 24 {
		t.Fatal("input after finish")
	}
}

func TestBridgeReadyDeadline(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		// 初期化に応答せず、クライアントの期限切れまで接続を保持する。
		_, _, _ = conn.Read(r.Context())
		_, _, _ = conn.Read(r.Context())
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	bridge := NewBridge(Resolver{}, "test", Settings{})
	if _, err := bridge.readReadyEvent(ctx, conn); !IsCode(err, CodeSessionTimeout) {
		t.Fatalf("ready deadline: %v", err)
	}
}

func TestBridgeFinishDrainsQueuedPCM(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		for i := 0; i < 3; i++ {
			kind, data, err := conn.Read(r.Context())
			if err != nil || kind != websocket.MessageBinary || len(data) != 2 || data[0] != byte(i) {
				t.Errorf("PCM frame %d: kind=%v data=%v err=%v", i, kind, data, err)
				return
			}
		}
		kind, data, err := conn.Read(r.Context())
		if err != nil || kind != websocket.MessageText || string(data) != `{"type":"finish"}` {
			t.Errorf("finish: kind=%v data=%s err=%v", kind, data, err)
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	bridge := NewBridge(Resolver{}, "test", Settings{})
	for i := 0; i < 3; i++ {
		_ = bridge.Submit([]byte{byte(i), 0})
	}
	bridge.Finish()
	if err := bridge.send(ctx, conn); err != nil {
		t.Fatal(err)
	}
	select {
	case <-bridge.FinishSent():
	default:
		t.Fatal("finish not sent")
	}
	// サーバーの読み取り終了を待ってからテストを終了する。
	_, _, _ = conn.Read(ctx)
}
