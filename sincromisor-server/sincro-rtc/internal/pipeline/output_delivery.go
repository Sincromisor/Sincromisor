package pipeline

import (
	"context"
	"errors"
	"time"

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

// enqueueOutputLocked は呼び出し元が出力ロックを持つ間だけ、その世代のキューへ送る。
// 再初期化の予約で待機を解除する。すでに送信できた結果は、同じロックで世代を進める前に確定する。
func enqueueOutputLocked[T any](c *Coordinator, service pclient.Service, target chan Output[T], value Output[T]) (bool, error) {
	c.mu.Lock()
	if !c.runningGenerationLocked(value.Generation) {
		c.mu.Unlock()
		c.recordStaleDrop(service)
		return false, nil
	}
	ctx := c.work.ctx
	c.mu.Unlock()
	timeout := c.wait(ctx, outputBackpressure)
	retry := time.NewTicker(2 * time.Millisecond)
	defer retry.Stop()
	for {
		c.mu.Lock()
		current := c.runningGenerationLocked(value.Generation)
		c.mu.Unlock()
		if !current {
			c.recordStaleDrop(service)
			return false, nil
		}
		if outputCancelled(c, value) {
			return false, nil
		}
		select {
		case target <- value:
			c.signalOutput(service)
			return true, nil
		default:
		}
		// キュー待ちの間は取消・世代更新が出力境界を取得できるようにする。
		c.outputMu.Unlock()
		var err error
		select {
		case <-timeout:
			err = errors.New("pipeline output backpressure timeout")
		case <-ctx.Done():
			err = ErrClosed
		case <-retry.C:
		}
		c.outputMu.Lock()
		if err != nil {
			return false, err
		}
	}
}

func outputCancelled[T any](c *Coordinator, value Output[T]) bool {
	switch item := any(value.Value).(type) {
	case protocol.SynthesizerChunk:
		return c.IsCancelled(value.Generation, item.SpeechID, item.AttemptID)
	case protocol.ChatMessage:
		return item.MessageType != "user" && c.IsCancelled(value.Generation, item.SpeechID, value.AttemptID)
	default:
		return false
	}
}
