package datachannel

import (
	"encoding/json"
	"fmt"

	outputmedia "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/output"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

type chatMessagePayload struct {
	SpeechID       int64   `json:"speech_id"`
	MessageID      string  `json:"message_id"`
	MessageType    string  `json:"message_type"`
	SpeakerID      string  `json:"speaker_id"`
	SpeakerName    string  `json:"speaker_name"`
	ExpressionCode *int64  `json:"expression_code,omitempty"`
	Message        string  `json:"message"`
	CreatedAt      float64 `json:"created_at"`
}

type speechCancelledPayload struct {
	Type     string `json:"type"`
	SpeechID int64  `json:"speech_id"`
	Reason   string `json:"reason"`
}

// EnqueueSpeechCancelled は中断された応答の口形・テロップを即時停止させる制御通知をtext_chへ追加する。
// 既存のChatMessageとはtypeキーの有無で区別し、取消通知自体は後続のCancelSpeechで破棄しない。
func (d *Dispatcher) EnqueueSpeechCancelled(speechID int64, reason string) error {
	return d.enqueueJSON(speechCancelledPayload{
		Type:     "speech_cancelled",
		SpeechID: speechID,
		Reason:   reason,
	}, false)
}

// EnqueueText はpipeline ChatMessageを明示的なFrontend JSON schemaへ変換してFIFOへ加える。
//
// ExpressionCodeのnilはfield欠落、zeroは保持する。payloadはUTF-8 JSON textとして64 KiB以下に制限する。
func (d *Dispatcher) EnqueueText(message protocol.ChatMessage) error {
	return d.EnqueueTextConfirmed(message, true)
}

// EnqueueTextConfirmed は応答の確定状態を送信キュー内だけに保持する。
func (d *Dispatcher) EnqueueTextConfirmed(message protocol.ChatMessage, confirmed bool) error {
	return d.enqueueJSON(chatMessagePayload{
		SpeechID:       message.SpeechID,
		MessageID:      message.MessageID,
		MessageType:    message.MessageType,
		SpeakerID:      message.SpeakerID,
		SpeakerName:    message.SpeakerName,
		ExpressionCode: message.ExpressionCode,
		Message:        message.Message,
		CreatedAt:      message.CreatedAt,
	}, !confirmed && message.MessageType != "user")
}

// EnqueueJSON は信頼性のあるtext_chへJSONを追加する。
func (d *Dispatcher) EnqueueJSON(message any) error {
	return d.enqueueJSON(message, false)
}

func (d *Dispatcher) enqueueJSON(message any, cancelable bool) error {
	payload, err := marshalDataChannelPayload(message)
	if err != nil {
		return err
	}
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return ErrDataChannelDispatcherClosed
	}
	if len(d.textQueue) == textQueueCapacity {
		d.mu.Unlock()
		count := d.textRejected.Add(1)
		d.logger.Warn("rejected data channel event",
			"stage", "text", "reason", "output_backpressure", "count", count,
		)
		d.recorder.QueueOverflow("text", "reject_close")
		return ErrTextQueueFull
	}
	event := queuedEvent{payload: payload}
	if chat, ok := message.(chatMessagePayload); ok {
		event.speechID = chat.SpeechID
		event.cancelable = cancelable
	}
	d.textQueue = append(d.textQueue, event)
	d.textEnqueued.Add(1)
	d.recorder.QueueDepthDelta("text", 1)
	d.mu.Unlock()
	signal(d.textWake)
	return nil
}

// EnqueueTelop はaudio tickと同期済みtelopをunordered queueへ加える。
//
// queue満杯時は最古の未送信eventだけをdropし、incomingを保持してsessionを継続する。
func (d *Dispatcher) EnqueueTelop(event outputmedia.TelopPayload) error {
	payload, err := marshalDataChannelPayload(event)
	if err != nil {
		return err
	}
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return ErrDataChannelDispatcherClosed
	}
	overflow := len(d.telopQueue) == telopQueueCapacity
	if overflow {
		copy(d.telopQueue, d.telopQueue[1:])
		d.telopQueue = d.telopQueue[:len(d.telopQueue)-1]
		count := d.telopDropped.Add(1)
		d.logger.Warn("dropped data channel event",
			"stage", "telop", "reason", "queue_overflow", "count", count,
		)
		d.recorder.QueueOverflow("telop", "drop_oldest")
	}
	d.telopQueue = append(d.telopQueue, queuedEvent{payload: payload, speechID: event.SpeechID, cancelable: true})
	if !overflow {
		d.recorder.QueueDepthDelta("telop", 1)
	}
	d.mu.Unlock()
	signal(d.telopWake)
	return nil
}

func marshalDataChannelPayload(value any) ([]byte, error) {
	payload, err := json.Marshal(value)
	if err != nil {
		return nil, fmt.Errorf("marshal data channel payload: %w", err)
	}
	if len(payload) > dataChannelPayloadLimit {
		return nil, ErrDataChannelPayloadTooLarge
	}
	return payload, nil
}
