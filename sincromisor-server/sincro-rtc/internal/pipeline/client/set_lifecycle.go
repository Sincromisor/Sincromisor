package client

import (
	"context"
	"errors"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline/discovery"
)

// Connect は4つのサービスへ順に接続し、途中の失敗時は構築済み接続を逆順に閉じる。
// 調停器から指定された採番起点を抽出器へ渡す。
func (f *setFactory) Connect(ctx context.Context, sessionID, talkMode string, startSpeechID, sequenceOffset int64) (result Set, err error) {
	cfg := DefaultConfig(sessionID, talkMode)
	cfg.ExtractorStartSpeechID = startSpeechID
	cfg.ExtractorSequenceOffset = sequenceOffset
	maxSilence, err := f.extractorSilence.ForMode(talkMode)
	if err != nil {
		return nil, err
	}
	cfg.ExtractorMaxSilenceMS = maxSilence
	// 提供しないモードは通信前に拒否し、再接続も同じ配置から選び直す。
	cfg.RecognizerService = discovery.Service(f.layout.RecognizerFor(talkMode))
	if cfg.RecognizerService == "" {
		return nil, errors.New("talk mode has no recognizer in this layout")
	}
	connectCtx, cancel := context.WithCancel(ctx)
	set := &connectionSet{cancel: cancel, closeDone: make(chan struct{})}
	// 後続のresolve/dialが取消で終わっても、最初の公開前切断を原因として返す。
	defer func() {
		set.mu.Lock()
		defer set.mu.Unlock()
		if err != nil && set.pending != nil {
			event := set.pending
			err = &ConnectError{Peer: event.Service, Operation: "activate", Err: event.Err, Terminal: event}
		}
	}()
	if set.extractor, err = NewExtractor(cfg, f.resolver, f.logger, f.now); err != nil {
		_ = set.Close()
		return nil, err
	}
	if err = set.extractor.Connect(connectCtx); err != nil {
		_ = set.Close()
		return nil, err
	}
	set.watch(ServiceExtractor, set.extractor.Events())
	if set.recognizer, err = NewRecognizer(cfg, f.resolver, f.logger); err != nil {
		_ = set.Close()
		return nil, err
	}
	if err = set.recognizer.Connect(connectCtx); err != nil {
		_ = set.Close()
		return nil, err
	}
	set.watch(ServiceRecognizer, set.recognizer.Events())
	if set.processor, err = NewProcessor(cfg, f.resolver, f.logger); err != nil {
		_ = set.Close()
		return nil, err
	}
	if err = set.processor.Connect(connectCtx); err != nil {
		_ = set.Close()
		return nil, err
	}
	set.watch(ServiceProcessor, set.processor.Events())
	if set.synth, err = NewSynthesizer(cfg, f.resolver, f.logger); err != nil {
		_ = set.Close()
		return nil, err
	}
	if err = set.synth.Connect(connectCtx); err != nil {
		_ = set.Close()
		return nil, err
	}
	set.watch(ServiceSynthesizer, set.synth.Events())
	return set, nil
}

// watch は最初の終了イベントを届け、Close が待つ監視処理を所有する。
// panic通知先も含むhandlerの境界は、呼び出し元のsafeCallbackが保護する。
func (s *connectionSet) watch(service Service, events <-chan Event) {
	s.wg.Go(func() {
		defer func() {
			if recover() != nil {
				s.mu.Lock()
				handler, published, closed := s.handler, s.published, s.closed
				s.mu.Unlock()
				if published && !closed && handler != nil {
					handler(Event{Service: service, Kind: EventPanic})
				}
			}
		}()
		event, ok := <-events
		if !ok {
			return
		}
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			return
		}
		if !s.published {
			if s.pending == nil {
				copy := event
				s.pending = &copy
			}
			cancel := s.cancel
			s.mu.Unlock()
			// 構築中の失敗は後続clientのresolve/dialを中断し、factoryがpartial set全体を逆順に閉じる。
			cancel()
			return
		}
		handler := s.handler
		s.mu.Unlock()
		handler(event)
	})
}

func (s *connectionSet) Extractor() ExtractorConnection     { return s.extractor }
func (s *connectionSet) Recognizer() RecognizerConnection   { return s.recognizer }
func (s *connectionSet) Processor() ProcessorConnection     { return s.processor }
func (s *connectionSet) Synthesizer() SynthesizerConnection { return s.synth }

func (s *connectionSet) Activate(handler func(Event)) error {
	if handler == nil {
		return errors.New("pipeline client set event handler must not be nil")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return errors.New("pipeline client set is closed")
	}
	if s.published {
		return errors.New("pipeline client set is already active")
	}
	if s.pending != nil {
		return &ConnectError{Peer: s.pending.Service, Operation: "activate", Err: s.pending.Err, Terminal: s.pending}
	}
	s.handler = handler
	s.published = true
	return nil
}

// Close は構築済みconnectionを依存順の逆に閉じ、監視workerの終了まで待つ。
func (s *connectionSet) Close() error {
	s.closeOnce.Do(func() {
		s.mu.Lock()
		s.closed = true
		s.cancel()
		s.mu.Unlock()
		if s.synth != nil {
			s.closeErr = errors.Join(s.closeErr, s.synth.Close())
		}
		if s.processor != nil {
			s.closeErr = errors.Join(s.closeErr, s.processor.Close())
		}
		if s.recognizer != nil {
			s.closeErr = errors.Join(s.closeErr, s.recognizer.Close())
		}
		if s.extractor != nil {
			s.closeErr = errors.Join(s.closeErr, s.extractor.Close())
		}
		s.wg.Wait()
		close(s.closeDone)
	})
	<-s.closeDone
	return s.closeErr
}
