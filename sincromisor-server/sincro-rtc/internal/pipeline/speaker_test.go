package pipeline

import (
	"testing"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

func TestConversationUsesConfiguredSpeakerIdentity(t *testing.T) {
	defaultConv := newConversation("sess-1")
	defaultMsg := defaultConv.recognitionMessage(protocol.RecognizerResult{
		SessionID: "sess-1",
		SpeechID:  1,
		Confirmed: true,
		Result:    []protocol.RecognitionToken{{Text: "こんにちは"}},
	})
	if defaultMsg.SpeakerID != "local-default" || defaultMsg.SpeakerName != "" {
		t.Fatalf("default speaker = (%q, %q), want (local-default, \"\")", defaultMsg.SpeakerID, defaultMsg.SpeakerName)
	}

	authConv := newConversationWithSpeaker("sess-2", SpeakerIdentity{
		UserID:      "01USERADMIN000000000000000",
		DisplayName: "太郎",
		Role:        "admin",
	})
	authMsg := authConv.recognitionMessage(protocol.RecognizerResult{
		SessionID: "sess-2",
		SpeechID:  2,
		Confirmed: true,
		Result:    []protocol.RecognitionToken{{Text: "おはよう"}},
	})
	if authMsg.SpeakerID != "01USERADMIN000000000000000" || authMsg.SpeakerName != "太郎" {
		t.Fatalf("auth speaker = (%q, %q)", authMsg.SpeakerID, authMsg.SpeakerName)
	}
}

func TestNormalizeSpeakerIdentityRejectsUnknownRole(t *testing.T) {
	if _, err := normalizeSpeakerIdentity(SpeakerIdentity{UserID: "u1", Role: "superuser"}); err == nil {
		t.Fatal("normalizeSpeakerIdentity(superuser) error = nil, want error")
	}
	got, err := normalizeSpeakerIdentity(SpeakerIdentity{})
	if err != nil || got != DefaultSpeakerIdentity {
		t.Fatalf("normalizeSpeakerIdentity(empty) = (%+v, %v), want %+v", got, err, DefaultSpeakerIdentity)
	}
}
