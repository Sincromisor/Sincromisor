package pipeline

import (
	"context"

	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/protocol"
)

// NextText は選択破棄と同じ境界で先頭の文字出力を取得する。
func (c *Coordinator) NextText(ctx context.Context) (Output[protocol.ChatMessage], bool) {
	return takeOutput(ctx, c, c.textOut, c.textReady)
}

// NextSynth は選択破棄と同じ境界で先頭の音声出力を取得する。
func (c *Coordinator) NextSynth(ctx context.Context) (Output[protocol.SynthesizerChunk], bool) {
	return takeOutput(ctx, c, c.synthOut, c.synthReady)
}

// takeOutput は出力ロックの外で通知を待ち、キューの選択除去中に途中の項目を取り出さない。
func takeOutput[T any](ctx context.Context, c *Coordinator, queue <-chan Output[T], ready <-chan struct{}) (Output[T], bool) {
	for {
		c.outputMu.Lock()
		select {
		case value, ok := <-queue:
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
