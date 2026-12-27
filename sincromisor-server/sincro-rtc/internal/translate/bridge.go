package translate

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate/protocol"
)

const (
	bridgeInputCapacity   = 25
	bridgeEventCapacity   = 64
	bridgeDialTimeout     = 5 * time.Second
	bridgeWriteTimeout    = 5 * time.Second
	bridgeReadyTimeout    = 10 * time.Second
	bridgeMaxReadBytes    = 512 << 10
	bridgeMaxPCMBytes     = 65536
	bridgeInputSampleRate = 16000
	bridgeInputBytes      = 2
	bridgeInputChannels   = 1
)

// Bridge はセッション所有の入力FIFOと下流イベントを管理する。
// 入力は20ms枠25件、出力は64イベントを上限とする。出力が満杯なら順序を保てないためセッションを終了する。
// Runの終了時に書込担当を取り消して待ち合わせる。
type Bridge struct {
	resolver   Resolver
	id         string
	settings   Settings
	mu         sync.Mutex
	input      chan []byte
	finished   bool
	finish     chan struct{}
	finishSent chan struct{}
	events     chan protocol.SpeechTranslatorEvent
}

// NewBridge は接続せず有限キューを準備する。
func NewBridge(resolver Resolver, id string, settings Settings) *Bridge {
	return &Bridge{
		resolver:   resolver,
		id:         id,
		settings:   settings,
		input:      make(chan []byte, bridgeInputCapacity),
		finish:     make(chan struct{}),
		finishSent: make(chan struct{}),
		events:     make(chan protocol.SpeechTranslatorEvent, bridgeEventCapacity),
	}
}

// Submit は新しいPCMを保持し、満杯時は最古の枠を破棄する。
func (b *Bridge) Submit(pcm []byte) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.finished {
		return nil
	}
	select {
	case b.input <- append([]byte(nil), pcm...):
	default:
		select {
		case <-b.input:
		default:
		}
		b.input <- append([]byte(nil), pcm...)
	}
	return nil
}

// Finish は新規入力を止め、話し終え通知を一度だけ予約する。
func (b *Bridge) Finish() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.finished {
		b.finished = true
		close(b.finish)
	}
}

// FinishSent は下流へのfinish送信完了を通知する。
func (b *Bridge) FinishSent() <-chan struct{} { return b.finishSent }

// Events は受信順の出力を返す。
func (b *Bridge) Events() <-chan protocol.SpeechTranslatorEvent { return b.events }

func write(ctx context.Context, conn *websocket.Conn, kind websocket.MessageType, data []byte) error {
	deadline, cancel := context.WithTimeout(ctx, bridgeWriteTimeout)
	defer cancel()
	err := conn.Write(deadline, kind, data)
	if errors.Is(deadline.Err(), context.DeadlineExceeded) {
		return newError(CodeSessionTimeout, err)
	}
	return err
}

// Run は初期化、入出力通信、終端を管理し固定エラー分類を返す。
func (b *Bridge) Run(ctx context.Context, status func(protocol.SpeechTranslatorEvent) error) error {
	conn, initialSequence, err := b.dialAndHandshake(ctx, status)
	if err != nil {
		return err
	}
	workerCtx, stop := context.WithCancel(ctx)
	writerDone, writeFailure := b.startWriter(workerCtx, stop, conn)
	defer func() {
		stop()
		_ = conn.CloseNow()
		<-writerDone
	}()
	return b.receiveLoop(workerCtx, conn, initialSequence, writeFailure, status)
}

func (b *Bridge) dialAndHandshake(
	ctx context.Context,
	status func(protocol.SpeechTranslatorEvent) error,
) (*websocket.Conn, int64, error) {
	url, err := b.resolver.Resolve(ctx)
	if err != nil {
		return nil, 0, newError(CodeTranslatorUnavailable, err)
	}
	dialCtx, cancel := context.WithTimeout(ctx, bridgeDialTimeout)
	conn, _, err := websocket.Dial(dialCtx, url, nil)
	cancel()
	if err != nil {
		return nil, 0, newError(CodeTranslatorUnavailable, err)
	}
	conn.SetReadLimit(bridgeMaxReadBytes)
	if err := b.sendInitialize(ctx, conn); err != nil {
		_ = conn.CloseNow()
		return nil, 0, err
	}
	event, err := b.readReadyEvent(ctx, conn)
	if err != nil {
		_ = conn.CloseNow()
		return nil, 0, err
	}
	if err := status(event); err != nil {
		_ = conn.CloseNow()
		return nil, 0, err
	}
	return conn, event.Sequence, nil
}

func (b *Bridge) sendInitialize(ctx context.Context, conn *websocket.Conn) error {
	init := protocol.SpeechTranslatorInitializeRequest{
		SessionID:         b.id,
		Direction:         b.settings.Direction,
		InputSamplingRate: bridgeInputSampleRate,
		InputSampleBytes:  bridgeInputBytes,
		InputChannels:     bridgeInputChannels,
		VoiceSample:       b.settings.VoiceSample,
	}
	if init.VoiceSample != nil {
		rate := int64(bridgeInputSampleRate)
		init.VoiceSampleSamplingRate = &rate
	}
	data, err := protocol.EncodeInitialize(init)
	if err != nil {
		return newError(CodeProtocolError, err)
	}
	if err := write(ctx, conn, websocket.MessageBinary, data); err != nil {
		return writeError(err, CodeTranslatorUnavailable)
	}
	return nil
}

func (b *Bridge) readReadyEvent(ctx context.Context, conn *websocket.Conn) (protocol.SpeechTranslatorEvent, error) {
	readyCtx, stopReady := context.WithTimeout(ctx, bridgeReadyTimeout)
	kind, data, err := conn.Read(readyCtx)
	defer stopReady()
	if errors.Is(readyCtx.Err(), context.DeadlineExceeded) {
		return protocol.SpeechTranslatorEvent{}, newError(CodeSessionTimeout, err)
	}
	if errors.Is(err, websocket.ErrMessageTooBig) {
		return protocol.SpeechTranslatorEvent{}, newError(CodeProtocolError, err)
	}
	if err != nil {
		return protocol.SpeechTranslatorEvent{}, newError(CodeTranslatorUnavailable, err)
	}
	event, err := protocol.DecodeEvent(data)
	if err != nil || kind != websocket.MessageBinary || event.Sequence != 1 {
		return protocol.SpeechTranslatorEvent{}, newError(CodeProtocolError, err)
	}
	if event.EventType == "error" {
		return protocol.SpeechTranslatorEvent{}, newError(*event.ErrorCode, nil)
	}
	if event.EventType != "ready" {
		return protocol.SpeechTranslatorEvent{}, newError(CodeProtocolError, nil)
	}
	return event, nil
}

func (b *Bridge) startWriter(
	workerCtx context.Context,
	stop context.CancelFunc,
	conn *websocket.Conn,
) (<-chan struct{}, <-chan error) {
	writerDone := make(chan struct{})
	writeFailure := make(chan error, 1)
	go func() {
		defer close(writerDone)
		defer func() {
			if recover() != nil {
				writeFailure <- newError(CodeEngineError, nil)
				stop()
			}
		}()
		if err := b.send(workerCtx, conn); err != nil {
			writeFailure <- err
			stop()
		}
	}()
	return writerDone, writeFailure
}

func (b *Bridge) receiveLoop(
	workerCtx context.Context,
	conn *websocket.Conn,
	sequence int64,
	writeFailure <-chan error,
	status func(protocol.SpeechTranslatorEvent) error,
) error {
	for {
		kind, data, err := conn.Read(workerCtx)
		if errors.Is(err, websocket.ErrMessageTooBig) {
			return newError(CodeProtocolError, err)
		}
		if err != nil {
			select {
			case failure := <-writeFailure:
				return failure
			default:
				return newError(CodeEngineError, err)
			}
		}
		event, err := protocol.DecodeEvent(data)
		if err != nil || kind != websocket.MessageBinary || event.Sequence <= sequence {
			return newError(CodeProtocolError, err)
		}
		sequence = event.Sequence
		done, err := b.dispatchEvent(workerCtx, event, status)
		if err != nil || done {
			return err
		}
	}
}

func (b *Bridge) dispatchEvent(
	workerCtx context.Context,
	event protocol.SpeechTranslatorEvent,
	status func(protocol.SpeechTranslatorEvent) error,
) (bool, error) {
	switch event.EventType {
	case "error":
		return false, newError(*event.ErrorCode, nil)
	case "late":
		return false, status(event)
	case "audio", "text", "done":
		select {
		case b.events <- event:
		case <-workerCtx.Done():
			return false, newError(CodeEngineError, workerCtx.Err())
		default:
			// 有限FIFO満杯時は順序を壊さず、送信詰まりとして終了する。
			return false, newError(CodeSessionTimeout, nil)
		}
		return event.EventType == "done", nil
	default:
		return false, newError(CodeProtocolError, nil)
	}
}

func (b *Bridge) send(ctx context.Context, conn *websocket.Conn) error {
	for {
		select {
		case <-b.finish:
			return b.drainAndFinish(ctx, conn)
		default:
		}
		select {
		case <-ctx.Done():
			return nil
		case <-b.finish:
			return b.drainAndFinish(ctx, conn)
		case pcm := <-b.input:
			if err := writePCM(ctx, conn, pcm); err != nil {
				return err
			}
		}
	}
}

// drainAndFinish はFinishで入力受付を閉じた後、残存PCMを送信順に排出する。
func (b *Bridge) drainAndFinish(ctx context.Context, conn *websocket.Conn) error {
	for {
		select {
		case pcm := <-b.input:
			if err := writePCM(ctx, conn, pcm); err != nil {
				return err
			}
		default:
			return b.writeFinish(ctx, conn)
		}
	}
}

func writePCM(ctx context.Context, conn *websocket.Conn, pcm []byte) error {
	if len(pcm) == 0 || len(pcm)%2 != 0 || len(pcm) > bridgeMaxPCMBytes {
		return newError(CodeProtocolError, nil)
	}
	if err := write(ctx, conn, websocket.MessageBinary, pcm); err != nil {
		return writeError(err, CodeEngineError)
	}
	return nil
}

func (b *Bridge) writeFinish(ctx context.Context, conn *websocket.Conn) error {
	data, _ := protocol.EncodeControl(protocol.SpeechTranslatorControlRequest{Type: "finish"})
	if err := write(ctx, conn, websocket.MessageText, data); err != nil {
		return writeError(err, CodeEngineError)
	}
	close(b.finishSent)
	return nil
}

func writeError(err error, fallbackCode string) error {
	if IsCode(err, CodeSessionTimeout) {
		return err
	}
	return newError(fallbackCode, err)
}
