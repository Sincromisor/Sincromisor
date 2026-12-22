package translate

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

func TestResolverModes(t *testing.T) {
	ctx := context.Background()
	cfg := config.Config{Translate: config.TranslateConfig{Mode: "auto", Host: "localhost", Port: 8009}}
	if (Resolver{cfg}).Available(ctx) {
		t.Fatal("auto without consul")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/health/service/SpeechTranslator" || r.URL.Query().Get("passing") != "true" {
			t.Error("incorrect discovery")
		}
		fmt.Fprint(w, `[{"Service":{"Address":"localhost","Port":8009}}]`)
	}))
	defer server.Close()
	u, _ := url.Parse(server.URL)
	host, port, _ := net.SplitHostPort(u.Host)
	n, _ := strconv.Atoi(port)
	cfg.ConsulAgentHost = host
	cfg.ConsulAgentPort = uint(n)
	if !(Resolver{cfg}).Available(ctx) {
		t.Fatal("healthy translator unavailable")
	}
	cfg.Translate.Mode = "off"
	if (Resolver{cfg}).Available(ctx) {
		t.Fatal("off offered")
	}
	cfg.Translate.Mode = "on"
	cfg.ConsulAgentHost = ""
	endpoint, err := (Resolver{cfg}).Resolve(ctx)
	if err != nil || endpoint != "ws://localhost:8009/api/v1/SpeechTranslator/translate" {
		t.Fatal(endpoint, err)
	}
}
