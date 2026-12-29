package pipeline

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"math/big"
	"time"

	pclient "github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/client"
)

// connectUntilRunningは1世代の接続試行回数を所有する。初期接続または一部の接続に失敗しても
// 同じ世代を維持し、全接続を有効化できた場合だけループを抜けて試行回数を破棄する。
func (c *Coordinator) connectUntilRunning(initial bool) (result error) {
	attempt := uint(0)
	started := time.Now()
	c.mu.Lock()
	sessionID, generation := c.sessionID, c.generation
	c.mu.Unlock()
	// 取消や復旧を試行単位の失敗と分け、初期接続も同じ経路で対応付ける。
	defer func() {
		outcome := "success"
		if result != nil {
			outcome = "failed"
			if errors.Is(result, ErrClosed) || errors.Is(result, context.Canceled) {
				outcome = "cancelled"
			}
		}
		level := slog.LevelInfo
		if outcome == "failed" {
			level = slog.LevelError
		}
		c.logger.Log(context.Background(), level, "pipeline_connect_result", "event", "pipeline_connect_result", "stage", "pipeline_connect_result",
			"session_id", sessionID, "generation", generation, "initial", initial,
			"attempt", attempt, "duration_ms", time.Since(started).Milliseconds(), "outcome", outcome)
	}()
	for {
		c.mu.Lock()
		if c.state == StateClosed {
			c.mu.Unlock()
			return ErrClosed
		}
		ctx := c.sessionCtx
		sessionID, talkMode := c.sessionID, c.talkMode
		last := c.extraction
		var startSpeechID, sequenceOffset int64
		if last.seen {
			if last.speechID == math.MaxInt64 || last.sequenceID == math.MaxInt64 {
				// 次の番号が表現できない場合はセッションを終了する。
				// ここから同期Closeを呼ぶと再接続処理自身の終了待ちになるため、取消を通知する。
				c.cancel()
				c.mu.Unlock()
				return errors.New("extractor session identity exhausted")
			}
			// 旧接続の発話は途中であっても終了したものとして、新規発話から採番する。
			// 受理済みのIDだけを使うため、接続試行を繰り返しても起点は変わらない。
			startSpeechID, sequenceOffset = last.speechID+1, last.sequenceID
		}
		c.mu.Unlock()

		attempt++
		set, err := c.factory.Connect(ctx, sessionID, talkMode, startSpeechID, sequenceOffset)
		c.mu.Lock()
		closed := c.state == StateClosed
		c.mu.Unlock()
		if closed {
			if set != nil {
				_ = set.Close()
			}
			return ErrClosed
		}
		if err == nil {
			c.mu.Lock()
			if c.state == StateClosed {
				c.mu.Unlock()
				_ = set.Close()
				return ErrClosed
			}
			err = c.validateSet(set)
			if err == nil {
				// 有効化と稼働状態の公開を同じ状態ロック内で行う。イベント処理は解放まで待つため、
				// 接続構築中の失敗と稼働後の再初期化を取り違えない。
				generation := c.generation
				err = set.Activate(func(event pclient.Event) {
					c.safeCallback("pipeline_client_event", func() {
						c.onClientEvent(generation, event)
					})
				})
			}
			if err == nil {
				workCtx, cancel := context.WithCancel(ctx)
				work := &generationWork{
					number: c.generation, ctx: workCtx, cancel: cancel,
					input: newFrameQueue(c.observer), conv: newConversationWithSpeaker(sessionID, c.speakerIdentity()),
					spec: newSpeculativeState(), adoptReady: make(chan struct{}, 1), pauseCancel: make(chan struct{}, 1),
				}
				c.set, c.work = set, work
				err = c.transitionLocked(StateRunning)
				if err == nil {
					if initial {
						// 初回producerを開始する前にgeneration streamを確定する。ここではまだ
						// generation goroutineが存在せず、outputMuを待つproducer/resetはない。
						c.outputMu.Lock()
						c.notifyGeneration(c.generation)
						c.startGenerationLocked(work, set)
						c.outputMu.Unlock()
					} else {
						c.startGenerationLocked(work, set)
					}
				}
			}
			c.mu.Unlock()
			if err == nil {
				return nil
			}
			_ = set.Close()
		}
		delay, delayErr := c.retryDelay(attempt - 1)
		if delayErr != nil {
			_ = c.Close()
			return delayErr
		}
		attrs := []any{"event", "pipeline_connect_failed", "outcome", "failed", "stage", "pipeline_connect_failed", "session_id", sessionID,
			"generation", generation, "initial", initial, "attempt", attempt, "retry_delay_ms", delay.Milliseconds()}
		var failure *pclient.ConnectError
		if errors.As(err, &failure) {
			attrs = append(attrs, failure.DiagnosticAttrs()...)
		} else {
			attrs = append(attrs, "connect_stage", "activate")
			attrs = append(attrs, pclient.FailureAttrs(err)...)
		}
		c.logger.Warn("pipeline_connect_failed", attrs...)
		if waitErr := <-c.wait(ctx, delay); waitErr != nil {
			if initial && ctx.Err() != nil {
				return ctx.Err()
			}
			return ErrClosed
		}
	}
}

func (c *Coordinator) validateSet(set ClientSet) error {
	if set == nil || set.Extractor() == nil || set.Recognizer() == nil ||
		set.Processor() == nil || set.Synthesizer() == nil {
		return errors.New("pipeline factory returned nil client set member")
	}
	return nil
}

// startGenerationLocked は状態ロック下で6処理を同じ世代へ登録する。各処理は世代ctxで
// 終了し、Closeまたは再初期化の所有者がwgを待つ。認識送信と抽出受信を分けて保留を集約する。
func (c *Coordinator) startGenerationLocked(work *generationWork, set ClientSet) {
	work.wg.Add(6)
	c.goWork(work, "pipeline_pcm", func() { c.pcmLoop(work, set.Extractor()) })
	c.goWork(work, "pipeline_extractor", func() { c.extractorLoop(work, set.Extractor()) })
	c.goWork(work, "pipeline_recognition_send", func() { c.recognitionSendLoop(work, set.Recognizer()) })
	c.goWork(work, "pipeline_recognizer", func() { c.recognizerLoop(work, set.Recognizer(), set.Processor()) })
	c.goWork(work, "pipeline_processor", func() { c.processorLoop(work, set.Processor(), set.Synthesizer()) })
	c.goWork(work, "pipeline_synthesizer", func() { c.synthLoop(work, set.Synthesizer()) })
}

func (c *Coordinator) retryDelay(attempt uint) (time.Duration, error) {
	cap := RetryMin
	for index := uint(0); index < attempt && cap < RetryMax; index++ {
		if cap >= RetryMax/2 {
			cap = RetryMax
			break
		}
		cap *= 2
	}
	if cap > RetryMax {
		cap = RetryMax
	}
	return c.jitter(cap)
}

func cryptoJitter(cap time.Duration) (time.Duration, error) {
	if cap <= 0 {
		return 0, fmt.Errorf("retry cap must be positive")
	}
	value, err := rand.Int(rand.Reader, big.NewInt(int64(cap)+1))
	if err != nil {
		return 0, fmt.Errorf("generate retry jitter: %w", err)
	}
	return time.Duration(value.Int64()), nil
}

func realWait(ctx context.Context, delay time.Duration) <-chan error {
	result := make(chan error, 1)
	go func() {
		defer func() {
			if recover() != nil {
				result <- errors.New("pipeline retry waiter panic")
			}
		}()
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-timer.C:
			result <- nil
		case <-ctx.Done():
			result <- ctx.Err()
		}
	}()
	return result
}
