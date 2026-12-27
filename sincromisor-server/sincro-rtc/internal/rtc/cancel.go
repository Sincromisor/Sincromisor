package rtc

// CancelUtterance は発話取消をパイプライン・再生・表示に適用する。
func (s *Session) CancelUtterance(speechID int64, attemptID *int64, reason string) error {
	s.outboundMu.Lock()
	defer s.outboundMu.Unlock()
	if s.pipeline == nil {
		return nil
	}
	// 下流の書き込みを待つ前に再生・表示の未送信データを取り除く。
	s.output.CancelUtterance(speechID, attemptID)
	s.dispatcher.CancelSpeech(speechID)
	if s.outboundCancelled != nil {
		close(s.outboundCancelled)
		s.outboundCancelled = make(chan struct{})
	}
	return s.pipeline.CancelUtterance(speechID, attemptID, reason)
}
