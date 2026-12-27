package pipeline

import (
	"context"

	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// NextText は選択破棄と同じ境界で先頭の文字出力を取得する。
// 未確定の応答テキストはAckTextが呼ばれるまでin-flight対象として追跡し、Barge-inの対象収集漏れを防ぐ。
func (c *Coordinator) NextText(ctx context.Context) (Output[protocol.ChatMessage], bool) {
	return takeOutput(ctx, c, c.textOut, c.textReady, func(value Output[protocol.ChatMessage]) {
		if !value.Confirmed && value.Value.MessageType != "user" {
			c.inFlightText[value.Value.SpeechID]++
		}
	})
}

// AckText はSession側での文字出力適用（または破棄）完了を通知し、in-flight追跡から外す。
func (c *Coordinator) AckText(speechID int64) {
	c.outputMu.Lock()
	defer c.outputMu.Unlock()
	if count := c.inFlightText[speechID]; count <= 1 {
		delete(c.inFlightText, speechID)
	} else {
		c.inFlightText[speechID] = count - 1
	}
}

// NextSynth は選択破棄と同じ境界で先頭の音声出力を取得する。
// 取得したチャンクはAckSynthが呼ばれるまでin-flight対象として追跡し、EnqueueChunk前の隙間をなくす。
func (c *Coordinator) NextSynth(ctx context.Context) (Output[protocol.SynthesizerChunk], bool) {
	return takeOutput(ctx, c, c.synthOut, c.synthReady, func(value Output[protocol.SynthesizerChunk]) {
		c.inFlightSynth[value.Value.SpeechID]++
	})
}

// AckSynth はSession側での音声チャンク投入（または破棄）完了を通知し、in-flight追跡から外す。
func (c *Coordinator) AckSynth(speechID int64) {
	c.outputMu.Lock()
	defer c.outputMu.Unlock()
	if count := c.inFlightSynth[speechID]; count <= 1 {
		delete(c.inFlightSynth, speechID)
	} else {
		c.inFlightSynth[speechID] = count - 1
	}
}

// takeOutput は出力ロックの外で通知を待ち、キューの選択除去中に途中の項目を取り出さない。
func takeOutput[T any](
	ctx context.Context,
	c *Coordinator,
	queue <-chan Output[T],
	ready <-chan struct{},
	onTake func(Output[T]),
) (Output[T], bool) {
	for {
		c.outputMu.Lock()
		select {
		case value, ok := <-queue:
			if ok && onTake != nil {
				onTake(value)
			}
			c.outputMu.Unlock()
			return value, ok
		default:
			c.outputMu.Unlock()
		}
		select {
		case <-ctx.Done():
			return Output[T]{}, false
		case <-ready:
		}
	}
}

// signalOutput は出力ロック下で追加した項目を待機中の受け手へ通知する。
func (c *Coordinator) signalOutput(service pclient.Service) {
	ready := c.textReady
	if service == pclient.ServiceSynthesizer {
		ready = c.synthReady
	}
	select {
	case ready <- struct{}{}:
	default:
	}
}
