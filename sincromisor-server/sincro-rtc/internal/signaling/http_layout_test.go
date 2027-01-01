package signaling

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

func TestRecognizerLayoutHTTPContract(t *testing.T) {
	data, err := os.ReadFile("testdata/rtc-mode-layouts.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Layout            string
		ConversationModes []string
		Recognizers       map[string]string
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		t.Run(tc.Layout, func(t *testing.T) {
			layout, err := config.ParseRecognizerLayout(tc.Layout)
			if err != nil {
				t.Fatal(err)
			}
			session := &fakeSessions{}
			handler := newTestServerWithTimeout(t, session, "", time.Second, Options{RecognizerLayout: layout}).Handler()
			response := performRequest(handler, http.MethodGet, configPath, "")
			var got configResponse
			decodeResponse(t, response, &got)
			if response.Code != http.StatusOK || !slices.Equal(got.ConversationModes, tc.ConversationModes) || response.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("unexpected config %+v, headers %v", got, response.Header())
			}
			choice := "「キャラクターと話す」を選んでください"
			if tc.Layout == "cpu-sincro" {
				choice = "「キャラクターになる」を選んでください"
			}
			for _, mode := range []string{"chat", "sincro", "echo", "playback"} {
				if name := layout.RecognizerFor(mode); name != tc.Recognizers[mode] {
					t.Fatalf("recognizer for %s = %q, want %q", mode, name, tc.Recognizers[mode])
				}
				// 各要求を別の初回Offerとして検証し、成功済みAnswerの再送を除く。
				body := fmt.Sprintf(`{"sdp":"v=0","type":"offer","talk_mode":%q,"offer_request_id":%q,"offer_revision":1}`, mode, uuid.NewString())
				before := session.resourceBuildCalls.Load()
				reply := performRequest(handler, http.MethodPost, offerPath, body)
				if mode == "echo" || mode == "playback" || slices.Contains(tc.ConversationModes, mode) {
					if reply.Code != http.StatusOK || session.lastOffer.TalkMode != mode {
						t.Fatalf("offer %s: %d %s", mode, reply.Code, reply.Body)
					}
				} else if reply.Code != http.StatusUnprocessableEntity || !strings.Contains(reply.Body.String(), choice) || session.resourceBuildCalls.Load() != before {
					t.Fatalf("unavailable offer %s: %d %s, created %d", mode, reply.Code, reply.Body, session.resourceBuildCalls.Load()-before)
				}
			}
		})
	}
}

func TestLipSyncConfig(t *testing.T) {
	for audio, want := range map[bool]string{false: "mora", true: "audio"} {
		handler := newTestServerWithTimeout(t, &fakeSessions{}, "", time.Second, Options{AudioLipSync: audio}).Handler()
		var got configResponse
		decodeResponse(t, performRequest(handler, http.MethodGet, configPath, ""), &got)
		if got.LipSyncSource != want {
			t.Fatalf("got %q, want %q", got.LipSyncSource, want)
		}
	}
}
