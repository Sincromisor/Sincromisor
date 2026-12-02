package rtc

import "github.com/pion/webrtc/v4"

// handleICEConnectionState はPion ICE callbackをgrace/restart deadline/closeへ変換する。
//
// disconnectedは10秒の自然復旧猶予を開始し、connectedなら猶予だけをcancelする。failedまたは
// grace超過は15秒のrestart deadlineへ進み、connected通知だけではcancelせず成功updateを要求する。
// closedとdeadline発火は既存close-onceへ収束し、重複callbackは期限を延長しない。
func (s *Session) handleICEConnectionState(state webrtc.ICEConnectionState) {
	s.lifecycle.mu.Lock()
	from := s.lifecycle.iceState
	if from == "" {
		from = webrtc.ICEConnectionStateNew.String()
	}
	s.lifecycle.iceState = state.String()
	s.lifecycle.mu.Unlock()
	s.metrics().ICETransition(from, state.String())
	switch state {
	case webrtc.ICEConnectionStateClosed:
		_ = s.Close("ice_closed")
	case webrtc.ICEConnectionStateDisconnected:
		s.startDisconnectGrace()
	case webrtc.ICEConnectionStateFailed:
		s.requireRestart()
	case webrtc.ICEConnectionStateConnected, webrtc.ICEConnectionStateCompleted:
		s.recoverNaturally()
	default:
	}
}

// startDisconnectGrace は通信確立後、最初の切断通知で自然復旧の猶予を開始する。
func (s *Session) startDisconnectGrace() {
	s.lifecycle.mu.Lock()
	if s.lifecycle.terminalLocked() || s.lifecycle.recovery != recoveryNone {
		s.lifecycle.mu.Unlock()
		return
	}
	switch s.lifecycle.state {
	case stateTransportReady, stateMediaReady, stateRunning:
	default:
		s.lifecycle.mu.Unlock()
		return
	}
	s.lifecycle.recovery = recoveryGrace
	epoch := s.lifecycle.recoveryEpoch
	err := s.lifecycle.recoveryDeadlines.replace(
		disconnectGraceTimeout,
		s.SafeCallback("deadline_disconnect_grace", func() { s.disconnectGraceExpired(epoch) }),
	)
	s.lifecycle.mu.Unlock()
	if err != nil {
		_ = s.Close("deadline_error")
	}
}

// disconnectGraceExpired は猶予期限をdisconnect_graceとして1回記録してrestart-requiredへ進め、
// 追加15秒だけ同じSessionを保持する。後続restart期限の記録はrestartDeadlineExpiredが所有する。
func (s *Session) disconnectGraceExpired(epoch uint64) {
	s.lifecycle.mu.Lock()
	if s.lifecycle.terminalLocked() || s.lifecycle.recoveryEpoch != epoch || s.lifecycle.recovery != recoveryGrace {
		s.lifecycle.mu.Unlock()
		return
	}
	s.metrics().Deadline("disconnect_grace")
	err := s.startRestartDeadlineLocked()
	s.lifecycle.mu.Unlock()
	if err != nil {
		_ = s.Close("deadline_error")
	}
}

// requireRestart はfailed callbackをrestart-requiredへ進め、重複通知では期限を延長しない。
func (s *Session) requireRestart() {
	s.lifecycle.mu.Lock()
	if s.lifecycle.terminalLocked() || s.lifecycle.recovery == recoveryNeedsRestart {
		s.lifecycle.mu.Unlock()
		return
	}
	err := s.startRestartDeadlineLocked()
	s.lifecycle.mu.Unlock()
	if err != nil {
		_ = s.Close("deadline_error")
	}
}

// startRestartDeadlineLocked は失敗通知と自然復旧の猶予切れを、同じ復旧回の再起動期限へまとめる。
func (s *Session) startRestartDeadlineLocked() error {
	epoch := s.lifecycle.recoveryEpoch
	s.lifecycle.recovery = recoveryNeedsRestart
	return s.lifecycle.recoveryDeadlines.replace(restartDeadlineTimeout,
		s.SafeCallback("deadline_restart", func() { s.restartDeadlineExpired(epoch) }))
}

// restartDeadlineExpired は現行の復旧回と期限の種類が一致する場合だけ終了を開始する。
func (s *Session) restartDeadlineExpired(epoch uint64) {
	s.lifecycle.mu.Lock()
	if s.lifecycle.terminalLocked() || s.lifecycle.recoveryEpoch != epoch || s.lifecycle.recovery != recoveryNeedsRestart {
		s.lifecycle.mu.Unlock()
		return
	}
	started := s.beginCloseLocked("ice_restart_timeout")
	s.metrics().Deadline("restart")
	s.lifecycle.mu.Unlock()
	if started {
		s.startCleanup("ice_restart_timeout")
	}
}

// recoverNaturally はgrace中のconnectedだけを通常状態へ戻し、restart-requiredは維持する。
func (s *Session) recoverNaturally() {
	s.lifecycle.mu.Lock()
	defer s.lifecycle.mu.Unlock()
	if s.lifecycle.recovery != recoveryGrace {
		return
	}
	s.lifecycle.finishRecoveryLocked()
}

// finishRecoveryLocked は自然復旧または更新Offerの成功を確定する。Stopと競合して発火した
// コールバックも、状態ロックを取った時点で終了済みの復旧回を識別できる。
func (l *sessionLifecycle) finishRecoveryLocked() {
	l.recoveryEpoch++
	l.recovery = recoveryNone
	l.recoveryDeadlines.stop()
}
