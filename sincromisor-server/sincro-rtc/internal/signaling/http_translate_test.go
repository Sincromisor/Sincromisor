package signaling

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate"
)

func TestTranslateOfferContract(t *testing.T) {
	sessions := &fakeSessions{}
	resolver := translate.Resolver{Config: config.Config{Translate: config.TranslateConfig{Mode: "on"}}}
	handler := newTestServerWithTimeout(t, sessions, "", time.Second, Options{Translator: resolver}).Handler()
	off := newTestServer(t, &fakeSessions{}, "").Handler()
	id := uuid.NewString()
	body := func(mode, extra string) string {
		return fmt.Sprintf(`{"sdp":"v=0","type":"offer","talk_mode":%q,"offer_request_id":%q,"offer_revision":1%s}`, mode, id, extra)
	}
	for _, tc := range []struct {
		body string
		want int
	}{
		{body("chat", `,"translate":{}`), 400},
		{body("translate", `,"translate":null`), 400},
		{body("translate", `,"translate":{"direction":null}`), 400},
		{body("translate", `,"translate":{"direction":"ja2en","voice_preset":"female"}`), 400},
		{body("translate", `,"translate":{"direction":"ja2en","extra":true}`), 400},
		{body("translate", `,"translate":{"direction":"ja2en","voice_sample":"`+strings.Repeat("a", 1<<20)+`"}`), 413},
		{body("translate", ""), 200},
		{body("translate", `,"translate":{"direction":"ja2en","voice_preset":"self"}`), 200},
		{body("translate", `,"translate":{"direction":"en2ja"}`), 409},
	} {
		reply := performRequest(handler, http.MethodPost, offerPath, tc.body)
		if reply.Code != tc.want {
			t.Fatalf("status %d want %d: %s", reply.Code, tc.want, reply.Body)
		}
	}
	if reply := performRequest(off, http.MethodPost, offerPath, body("translate", "")); reply.Code != 422 {
		t.Fatal(reply.Code)
	}
	update := fmt.Sprintf(`{"sdp":"v=0","type":"offer","talk_mode":"translate","session_id":"01K1AF2Y0H0000000000000001","offer_request_id":%q,"offer_revision":2`, id)
	if reply := performRequest(handler, http.MethodPost, offerPath, update+`,"translate":null}`); reply.Code != 400 {
		t.Fatal(reply.Code)
	}
	if reply := performRequest(off, http.MethodPost, offerPath, update+"}"); reply.Code != 200 {
		t.Fatal(reply.Code)
	}
	if sessions.resourceBuildCalls.Load() != 1 {
		t.Fatal("multiple sessions created")
	}
	if reply := performRequest(handler, http.MethodGet, configPath, ""); !strings.Contains(reply.Body.String(), `"translate"`) {
		t.Fatal(reply.Body)
	}
}
