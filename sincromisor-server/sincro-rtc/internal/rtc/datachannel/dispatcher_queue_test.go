package datachannel

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	audiomedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/output"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

func TestDataChannelQueueOverflowPolicies(t *testing.T) {
	dispatcher := newDispatcherForTest(t, func(error) {})
	message := protocol.ChatMessage{MessageID: "id", Message: "text"}
	for index := 0; index < textQueueCapacity; index++ {
		if err := dispatcher.EnqueueText(message); err != nil {
			t.Fatalf("EnqueueText(%d) error = %v", index, err)
		}
	}
	if err := dispatcher.EnqueueText(message); !errors.Is(err, ErrTextQueueFull) {
		t.Fatalf("text overflow error = %v, want ErrTextQueueFull", err)
	}
	if len(dispatcher.textQueue) != textQueueCapacity {
		t.Fatalf("text queue length = %d", len(dispatcher.textQueue))
	}

	for index := 0; index <= telopQueueCapacity; index++ {
		if err := dispatcher.EnqueueTelop(audiomedia.TelopPayload{SpeechID: int64(index)}); err != nil {
			t.Fatalf("EnqueueTelop(%d) error = %v", index, err)
		}
	}
	if len(dispatcher.telopQueue) != telopQueueCapacity {
		t.Fatalf("telop queue length = %d", len(dispatcher.telopQueue))
	}
	var oldest audiomedia.TelopPayload
	if err := json.Unmarshal(dispatcher.telopQueue[0].payload, &oldest); err != nil {
		t.Fatalf("decode oldest telop: %v", err)
	}
	if oldest.SpeechID != 1 {
		t.Fatalf("oldest retained speech_id = %d, want 1", oldest.SpeechID)
	}
}

func TestDataChannelTextJSONSchemaAndSizeBoundary(t *testing.T) {
	zero := int64(0)
	payload, err := marshalDataChannelPayload(chatMessagePayload{
		SpeechID: 1, MessageID: "m", MessageType: "assistant",
		SpeakerID: "s", SpeakerName: "name", ExpressionCode: &zero,
		Message: "body", CreatedAt: 1.5,
	})
	if err != nil {
		t.Fatalf("marshalDataChannelPayload() error = %v", err)
	}
	got := string(payload)
	for _, field := range []string{
		`"speech_id":1`, `"message_id":"m"`, `"message_type":"assistant"`,
		`"speaker_id":"s"`, `"speaker_name":"name"`, `"expression_code":0`,
		`"message":"body"`, `"created_at":1.5`,
	} {
		if !strings.Contains(got, field) {
			t.Fatalf("payload %s lacks %s", got, field)
		}
	}
	nilPayload, err := marshalDataChannelPayload(chatMessagePayload{})
	if err != nil {
		t.Fatalf("marshal nil expression: %v", err)
	}
	if strings.Contains(string(nilPayload), "expression_code") {
		t.Fatalf("nil expression_code was not omitted: %s", nilPayload)
	}

	base, err := marshalDataChannelPayload(map[string]string{"message": ""})
	if err != nil {
		t.Fatalf("marshal base: %v", err)
	}
	exactMessage := strings.Repeat("a", dataChannelPayloadLimit-len(base))
	exact, err := marshalDataChannelPayload(map[string]string{"message": exactMessage})
	if err != nil || len(exact) != dataChannelPayloadLimit {
		t.Fatalf("exact payload = %d, %v", len(exact), err)
	}
	_, err = marshalDataChannelPayload(map[string]string{"message": exactMessage + "a"})
	if !errors.Is(err, ErrDataChannelPayloadTooLarge) {
		t.Fatalf("oversize error = %v", err)
	}
}

func TestCancelSpeechPreservesOtherQueuedEvents(t *testing.T) {
	dispatcher := newDispatcherForTest(t, func(error) {})
	for _, id := range []int64{1, 2} {
		if err := dispatcher.EnqueueTextConfirmed(protocol.ChatMessage{SpeechID: id, MessageType: "system"}, false); err != nil {
			t.Fatal(err)
		}
		if err := dispatcher.EnqueueTextConfirmed(protocol.ChatMessage{SpeechID: id, MessageType: "user"}, true); err != nil {
			t.Fatal(err)
		}
		if err := dispatcher.EnqueueTelop(audiomedia.TelopPayload{SpeechID: id}); err != nil {
			t.Fatal(err)
		}
	}
	dispatcher.CancelSpeech(1)
	if got := dispatcher.Stats(); got.TextQueued != 3 || got.TelopQueued != 1 {
		t.Fatalf("queue stats = %+v", got)
	}
}

func TestEnqueueSpeechCancelledSurvivesCancelSpeechAndActiveIDsTracked(t *testing.T) {
	dispatcher := newDispatcherForTest(t, func(error) {})
	if err := dispatcher.EnqueueTextConfirmed(protocol.ChatMessage{SpeechID: 2, MessageType: "system"}, false); err != nil {
		t.Fatal(err)
	}
	if err := dispatcher.EnqueueTelop(audiomedia.TelopPayload{SpeechID: 1}); err != nil {
		t.Fatal(err)
	}
	gotIDs := dispatcher.ActiveCancelableSpeechIDs()
	if len(gotIDs) != 2 || gotIDs[0] != 1 || gotIDs[1] != 2 {
		t.Fatalf("ActiveCancelableSpeechIDs() = %v; want [1 2]", gotIDs)
	}
	if err := dispatcher.EnqueueSpeechCancelled(1, "barge_in"); err != nil {
		t.Fatal(err)
	}
	// CancelSpeech(1)を再度呼んでもspeech_cancelled通知自体はcancelable=falseのため保持される。
	dispatcher.CancelSpeech(1)
	if got := dispatcher.Stats(); got.TextQueued != 2 || got.TelopQueued != 0 {
		t.Fatalf("queue stats after speech_cancelled = %+v; want text=2 telop=0", got)
	}
}
