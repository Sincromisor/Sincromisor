package translate

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate/protocol"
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
	return &Bridge{resolver: resolver, id: id, settings: settings, input: make(chan []byte, 25), finish: make(chan struct{}), finishSent: make(chan struct{}), events: make(chan protocol.SpeechTranslatorEvent, 64)}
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
	deadline, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	err := conn.Write(deadline, kind, data)
	if errors.Is(deadline.Err(), context.DeadlineExceeded) {
		return errors.New("session_timeout")
	}
	return err
}

// Run は初期化、入出力通信、終端を管理し固定エラー分類を返す。
func (b *Bridge) Run(ctx context.Context, status func(protocol.SpeechTranslatorEvent) error) error {
	url, err := b.resolver.Resolve(ctx)
	if err != nil {
		return errors.New("translator_unavailable")
	}
	dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	conn, _, err := websocket.Dial(dialCtx, url, nil)
	cancel()
	if err != nil {
		return errors.New("translator_unavailable")
	}
	defer conn.CloseNow()
	conn.SetReadLimit(512 << 10)
	init := protocol.SpeechTranslatorInitializeRequest{SessionID: b.id, Direction: b.settings.Direction, InputSamplingRate: 16000, InputSampleBytes: 2, InputChannels: 1, VoiceSample: b.settings.VoiceSample}
	if init.VoiceSample != nil {
		rate := int64(16000)
		init.VoiceSampleSamplingRate = &rate
	}
	data, err := protocol.EncodeInitialize(init)
	if err != nil {
		return errors.New("protocol_error")
	}
	if err = write(ctx, conn, websocket.MessageBinary, data); err != nil {
		return writeError(err, "translator_unavailable")
	}
	readyCtx, stopReady := context.WithTimeout(ctx, 10*time.Second)
	kind, data, err := conn.Read(readyCtx)
	stopReady()
	if errors.Is(err, websocket.ErrMessageTooBig) {
		return errors.New("protocol_error")
	}
	if err != nil {
		return errors.New("translator_unavailable")
	}
	event, err := protocol.DecodeEvent(data)
	if err != nil || kind != websocket.MessageBinary || event.Sequence != 1 {
		return errors.New("protocol_error")
	}
	if event.EventType == "error" {
		return errors.New(*event.ErrorCode)
	}
	if event.EventType != "ready" {
		return errors.New("protocol_error")
	}
	if err = status(event); err != nil {
		return err
	}
	workerCtx, stop := context.WithCancel(ctx)
	writerDone := make(chan struct{})
	writeFailure := make(chan error, 1)
	go func() {
		defer close(writerDone)
		defer func() {
			if recover() != nil {
				writeFailure <- errors.New("engine_error")
				stop()
			}
		}()
		if err := b.send(workerCtx, conn); err != nil {
			writeFailure <- err
			stop()
		}
	}()
	defer func() { stop(); conn.CloseNow(); <-writerDone }()
	sequence := event.Sequence
	for {
		kind, data, err = conn.Read(workerCtx)
		if errors.Is(err, websocket.ErrMessageTooBig) {
			return errors.New("protocol_error")
		}
		if err != nil {
			select {
			case failure := <-writeFailure:
				return failure
			default:
				return errors.New("engine_error")
			}
		}
		event, err = protocol.DecodeEvent(data)
		if err != nil || kind != websocket.MessageBinary || event.Sequence <= sequence {
			return errors.New("protocol_error")
		}
		sequence = event.Sequence
		switch event.EventType {
		case "error":
			return errors.New(*event.ErrorCode)
		case "late":
			if err = status(event); err != nil {
				return err
			}
		case "audio", "text", "done":
			select {
			case b.events <- event:
			case <-workerCtx.Done():
				return errors.New("engine_error")
			default:
				// 有限FIFO満杯時は順序を壊さず、送信詰まりとして終了する。
				return errors.New("session_timeout")
			}
			if event.EventType == "done" {
				return nil
			}
		default:
			return errors.New("protocol_error")
		}
	}
}
func (b *Bridge) send(ctx context.Context, conn *websocket.Conn) error {
	for {
		select {
		case <-b.finish:
			return b.writeFinish(ctx, conn)
		default:
		}
		select {
		case <-ctx.Done():
			return nil
		case <-b.finish:
			return b.writeFinish(ctx, conn)
		case pcm := <-b.input:
			if len(pcm) == 0 || len(pcm)%2 != 0 || len(pcm) > 65536 {
				return errors.New("protocol_error")
			}
			if err := write(ctx, conn, websocket.MessageBinary, pcm); err != nil {
				return writeError(err, "engine_error")
			}
		}
	}
}

func (b *Bridge) writeFinish(ctx context.Context, conn *websocket.Conn) error {
	data, _ := protocol.EncodeControl(protocol.SpeechTranslatorControlRequest{Type: "finish"})
	if err := write(ctx, conn, websocket.MessageText, data); err != nil {
		return writeError(err, "engine_error")
	}
	close(b.finishSent)
	return nil
}

func writeError(err error, fallback string) error {
	if err.Error() == "session_timeout" {
		return err
	}
	return errors.New(fallback)
}
