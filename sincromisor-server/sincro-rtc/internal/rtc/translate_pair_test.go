package rtc

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate/protocol"
)

func TestTranslatePairOrderedFinish(t *testing.T) {
	sent := make(chan time.Time, 1)
	closed := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(closed)
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
		defer cancel()
		kind, data, err := conn.Read(ctx)
		if err != nil || kind != websocket.MessageBinary {
			t.Error("initialization missing", err)
			return
		}
		if _, err := protocol.DecodeInitialize(data); err != nil {
			t.Error(err)
			return
		}
		emit := func(event protocol.SpeechTranslatorEvent) bool {
			data, err := protocol.EncodeEvent(event)
			if err == nil {
				err = conn.Write(ctx, websocket.MessageBinary, data)
			}
			if err != nil {
				t.Error(err)
				return false
			}
			return true
		}
		rate := int64(24000)
		text := " translated phrase"
		if !emit(protocol.SpeechTranslatorEvent{EventType: "ready", Sequence: 1}) {
			return
		}
		sent <- time.Now()
		pcm := make([]byte, 9600+480)
		for i := 1; i < len(pcm); i += 2 {
			pcm[i] = 16
		}
		if !emit(protocol.SpeechTranslatorEvent{EventType: "audio", Sequence: 2, AudioPCM: pcm, AudioSamplingRate: &rate}) ||
			!emit(protocol.SpeechTranslatorEvent{EventType: "text", Sequence: 3, Text: &text}) {
			return
		}
		for {
			kind, data, err = conn.Read(ctx)
			if err != nil {
				t.Error(err)
				return
			}
			if kind == websocket.MessageText {
				if _, err = protocol.DecodeControl(data); err != nil {
					t.Error(err)
					return
				}
				break
			}
		}
		emit(protocol.SpeechTranslatorEvent{EventType: "audio", Sequence: 4, AudioPCM: make([]byte, 960), AudioSamplingRate: &rate})
		emit(protocol.SpeechTranslatorEvent{EventType: "done", Sequence: 5})
	}))
	defer server.Close()
	u, _ := url.Parse(server.URL)
	host, port, _ := net.SplitHostPort(u.Host)
	n, _ := strconv.Atoi(port)
	manager := newTestManager(t)
	logs := &translateTestLog{}
	manager.config.Logger = slog.New(slog.NewJSONHandler(logs, nil))
	manager.config.Translator = translate.Resolver{Config: config.Config{Translate: config.TranslateConfig{Mode: "on", Host: host, Port: uint(n)}}}
	defer manager.CloseAll(testCloseContext(t), "test_teardown")
	messages := make(chan map[string]any, 16)
	var textChannel *webrtc.DataChannel
	browser, input, tracks := newEchoBrowserPeer(t, func(ch *webrtc.DataChannel) {
		if ch.Label() != textChannelLabel {
			return
		}
		textChannel = ch
		ch.OnMessage(func(message webrtc.DataChannelMessage) {
			var payload map[string]any
			if json.Unmarshal(message.Data, &payload) == nil {
				messages <- payload
			}
		})
	})
	defer browser.Close()
	answer := negotiatePairWithMode(t, manager, browser, "translate")
	session := activeSession(t, manager, answer.SessionID)
	if session.pipeline != nil {
		t.Fatal("created coordinator")
	}
	track := waitEchoRemoteTrack(t, tracks)
	writeEchoTone(t, input, 440)
	readNonSilentEcho(t, track)
	start := <-sent
	receive := func() map[string]any {
		select {
		case m := <-messages:
			return m
		case <-time.After(3 * time.Second):
			t.Fatal("missing translate message")
			return nil
		}
	}
	if m := receive(); m["status"] != "ready" {
		t.Fatal(m)
	}
	if m := receive(); m["type"] != "translate_text" || m["sequence"] != float64(1) || time.Since(start) < 160*time.Millisecond {
		t.Fatal("text preceded audio", m)
	}
	bridgeBefore := session.translation
	restart, err := browser.CreateOffer(&webrtc.OfferOptions{ICERestart: true})
	if err != nil {
		t.Fatal(err)
	}
	gather := webrtc.GatheringCompletePromise(browser)
	if err = browser.SetLocalDescription(restart); err != nil {
		t.Fatal(err)
	}
	<-gather
	restartSDP, hostIP := singleHostCandidateSDP(t, browser.LocalDescription().SDP, "")
	update, err := manager.Update(context.Background(), UpdateOffer{SDP: restartSDP, Type: "offer", TalkMode: "translate", SessionID: answer.SessionID, OfferRequestID: rtcTestOfferRequestID, Revision: 2})
	if err != nil {
		t.Fatal(err)
	}
	answerSDP, _ := singleHostCandidateSDP(t, update.SDP, hostIP)
	if err = browser.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answerSDP}); err != nil {
		t.Fatal(err)
	}
	if session.translation != bridgeBefore {
		t.Fatal("translation replaced on restart")
	}
	if err := textChannel.SendText(`{"type":"translate_finish"}`); err != nil {
		t.Fatal(err)
	}
	if m := receive(); m["status"] != "done" {
		t.Fatal(m)
	}
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("downstream remained open")
	}
	_ = session.Close("normal")
	waitSessionDone(t, session)
	logged := logs.String()
	if strings.Contains(logged, "translated phrase") || strings.Contains(logged, "v=0") || !strings.Contains(logged, "translate session started") || !strings.Contains(logged, "translate session closed") {
		t.Fatal("translation log contract violated")
	}
}

type translateTestLog struct {
	mu   sync.Mutex
	data bytes.Buffer
}

func (l *translateTestLog) Write(data []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.data.Write(data)
}
func (l *translateTestLog) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.data.String() }

func TestTranslatePairDownstreamDisconnect(t *testing.T) {
	release := make(chan struct{})
	closed := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(closed)
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.CloseNow()
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		if _, _, err = conn.Read(ctx); err != nil {
			t.Error(err)
			return
		}
		data, _ := protocol.EncodeEvent(protocol.SpeechTranslatorEvent{EventType: "ready", Sequence: 1})
		if err = conn.Write(ctx, websocket.MessageBinary, data); err != nil {
			t.Error(err)
			return
		}
		select {
		case <-release:
		case <-ctx.Done():
		}
	}))
	defer server.Close()
	u, _ := url.Parse(server.URL)
	host, port, _ := net.SplitHostPort(u.Host)
	n, _ := strconv.Atoi(port)
	manager := newTestManager(t)
	manager.config.Translator = translate.Resolver{Config: config.Config{Translate: config.TranslateConfig{Mode: "on", Host: host, Port: uint(n)}}}
	defer manager.CloseAll(testCloseContext(t), "test_teardown")
	messages := make(chan map[string]any, 8)
	browser, _, _ := newEchoBrowserPeer(t, func(ch *webrtc.DataChannel) {
		if ch.Label() != textChannelLabel {
			return
		}
		ch.OnMessage(func(message webrtc.DataChannelMessage) {
			var payload map[string]any
			if json.Unmarshal(message.Data, &payload) == nil {
				messages <- payload
			}
		})
	})
	defer browser.Close()
	answer := negotiatePairWithMode(t, manager, browser, "translate")
	session := activeSession(t, manager, answer.SessionID)
	select {
	case msg := <-messages:
		if msg["status"] != "ready" {
			t.Fatal(msg)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("missing ready")
	}
	close(release)
	select {
	case msg := <-messages:
		if msg["status"] != "error" || msg["code"] != "engine_error" {
			t.Fatal(msg)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("missing error")
	}
	waitSessionDone(t, session)
	if manager.Count() != 0 {
		t.Fatal("session not released")
	}
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("websocket not released")
	}
}
