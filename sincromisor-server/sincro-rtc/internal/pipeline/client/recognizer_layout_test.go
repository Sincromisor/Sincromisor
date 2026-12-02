package client

import (
	"context"
	"errors"
	"net"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/discovery"
	"github.com/coder/websocket"
)

// 探索名だけでなく実際の接続先を数え、接続世代を作り直しても割当が変わらないことを確かめる。
func TestLayoutSelectsRecognizerOnEveryConnection(t *testing.T) {
	for _, row := range []struct {
		layout, mode  string
		cpu, rejected bool
	}{
		{"current", "chat", false, false}, {"current", "sincro", false, false},
		{"cpu-chat", "chat", true, false}, {"cpu-chat", "sincro", false, true},
		{"gemma-chat", "chat", true, false}, {"gemma-chat", "sincro", false, true},
		{"hybrid", "chat", true, false}, {"hybrid", "sincro", false, false},
	} {
		t.Run(row.layout+"/"+row.mode, func(t *testing.T) {
			var nemoCount, cpuCount atomic.Int32
			makeHandler := func(count *atomic.Int32) func(context.Context, *websocket.Conn, *http.Request) {
				return func(ctx context.Context, conn *websocket.Conn, request *http.Request) {
					if request.URL.Path == "/api/v1/SpeechRecognizer/recognize" {
						count.Add(1)
					}
					for {
						if _, _, err := conn.Read(ctx); err != nil {
							return
						}
					}
				}
			}
			nemo, nemoEndpoint := websocketServer(t, makeHandler(&nemoCount))
			defer nemo.Close()
			cpu, cpuEndpoint := websocketServer(t, makeHandler(&cpuCount))
			defer cpu.Close()
			resolver := resolverFunc(func(_ context.Context, service discovery.Service) (discovery.Endpoint, error) {
				if service == discovery.ServiceRecognizerCPU || service == discovery.ServiceRecognizerGemma {
					expected := discovery.ServiceRecognizerCPU
					if row.layout == "gemma-chat" {
						expected = discovery.ServiceRecognizerGemma
					}
					if service != expected {
						t.Errorf("resolved recognizer %s, want %s", service, expected)
					}
					return cpuEndpoint, nil
				}
				return nemoEndpoint, nil
			})
			layout, err := config.ParseRecognizerLayout(row.layout)
			if err != nil {
				t.Fatal(err)
			}
			factory, err := NewSetFactory(layout, resolver, testLogger(), time.Now)
			if err != nil {
				t.Fatal(err)
			}
			for range 2 {
				set, err := factory.Connect(context.Background(), "fixture-session", row.mode, 0, 0)
				if row.rejected {
					if err == nil {
						_ = set.Close()
						t.Fatal("unsupported mode connected")
					}
					continue
				}
				if err != nil {
					t.Fatal(err)
				}
				// Setの取消とCloseが重なると、既に閉じたソケットが返る場合がある。
				if err := set.Close(); err != nil && !errors.Is(err, net.ErrClosed) {
					t.Fatal(err)
				}
			}
			var wantCPU, wantNemo int32
			if !row.rejected {
				if row.cpu {
					wantCPU = 2
				} else {
					wantNemo = 2
				}
			}
			if cpuCount.Load() != wantCPU || nemoCount.Load() != wantNemo {
				t.Fatalf("connected CPU=%d NeMo=%d", cpuCount.Load(), nemoCount.Load())
			}
		})
	}
}
