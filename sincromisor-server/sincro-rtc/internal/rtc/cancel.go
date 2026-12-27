package rtc

import (
	"errors"
	"slices"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/pipeline"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/rtc/datachannel"
)

// ロック順序の不変条件:
// 取消・割り込み処理で複数ロックを取得する順序は常に
// s.outboundMu -> output(sendMu -> mu) / dispatcher(sendMu -> mu) -> pipeline.outputMu -> pipeline.mu
// の一方向とする。下流サービスへのWebSocket送信（DispatchCancel）は必ずs.outboundMuを解放した後に実行する。

// CancelUtterance は発話取消をパイプライン・再生・表示に適用する。
func (s *Session) CancelUtterance(speechID int64, attemptID *int64, reason string) error {
	s.outboundMu.Lock()
	if s.pipeline == nil {
		s.outboundMu.Unlock()
		return nil
	}
	op, err := s.registerCancelLocked(speechID, attemptID, reason, false)
	s.outboundMu.Unlock()
	if err != nil {
		return err
	}
	return s.pipeline.DispatchCancel(op)
}

// handleBargeIn は新規ユーザー発話で割り込み条件を満たした際、進行中の応答を一括で中断する。
//
// 生成中・合成中・出力キュー待機中・in-flight適用中・再生中・未送信テロップのいずれかに該当する
// 旧発話IDを同一のoutboundMu境界下で収集・登録し、ロック解放後に下流への取消フレームを送出する。
// 対象が1件以上あればtrue、アイドル状態で対象がなければ無操作でfalseを返す。
func (s *Session) handleBargeIn(event pipeline.BargeInEvent) bool {
	s.outboundMu.Lock()
	if s.pipeline == nil || s.ctx.Err() != nil {
		s.outboundMu.Unlock()
		return false
	}
	targets := s.activeBargeInTargetsLocked(event.TriggerSpeechID)
	if len(targets) == 0 {
		s.outboundMu.Unlock()
		return false
	}
	count := s.bargeInCount.Add(1)
	s.logger.Info(
		"barge_in_triggered", "event", "barge_in_triggered",
		"session_id", s.id,
		"trigger_speech_id", event.TriggerSpeechID,
		"cancelled_speech_ids", targets,
		"reason", event.TriggerReason,
		"count", count,
	)
	ops := make([]*pipeline.CancelOperation, 0, len(targets))
	for _, speechID := range targets {
		op, err := s.registerCancelLocked(speechID, nil, "barge_in", true)
		if err != nil {
			s.outboundMu.Unlock()
			return true
		}
		if op != nil {
			ops = append(ops, op)
		}
	}
	s.outboundMu.Unlock()
	for _, op := range ops {
		if err := s.pipeline.DispatchCancel(op); err != nil {
			// 下流への送信失敗はCoordinator側が世代再初期化へフォールバックする。
			return true
		}
	}
	return true
}

func (s *Session) activeBargeInTargetsLocked(triggerSpeechID int64) []int64 {
	var targets []int64
	appendBefore := func(ids []int64) {
		for _, id := range ids {
			if id < triggerSpeechID && !slices.Contains(targets, id) {
				targets = append(targets, id)
			}
		}
	}
	appendBefore(s.pipeline.ActiveResponseSpeechIDs(triggerSpeechID))
	if s.output != nil {
		appendBefore(s.output.ActiveSpeechIDs())
	}
	if s.dispatcher != nil {
		appendBefore(s.dispatcher.ActiveCancelableSpeechIDs())
	}
	slices.Sort(targets)
	return targets
}

// registerCancelLocked はoutboundMu保持下でローカル出力破棄・フロント通知投入・パイプライン取消登録だけを完結する。
func (s *Session) registerCancelLocked(
	speechID int64,
	attemptID *int64,
	reason string,
	notifyFrontend bool,
) (*pipeline.CancelOperation, error) {
	// 下流への送信より前に再生・表示の未送信データを取り除く。
	if s.output != nil {
		s.output.CancelUtterance(speechID, attemptID)
	}
	if s.dispatcher != nil {
		s.dispatcher.CancelSpeech(speechID)
		if notifyFrontend {
			if err := s.dispatcher.EnqueueSpeechCancelled(speechID, reason); err != nil &&
				!errors.Is(err, datachannel.ErrDataChannelDispatcherClosed) {
				logReason := "enqueue_failed"
				if errors.Is(err, datachannel.ErrTextQueueFull) {
					logReason = "output_backpressure"
				}
				s.logger.Warn("barge_in frontend cancel notification skipped",
					"session_id", s.id, "speech_id", speechID, "reason", logReason)
			}
		}
	}
	if s.outboundCancelled != nil {
		close(s.outboundCancelled)
		s.outboundCancelled = make(chan struct{})
	}
	return s.pipeline.RegisterCancel(speechID, attemptID, reason)
}
