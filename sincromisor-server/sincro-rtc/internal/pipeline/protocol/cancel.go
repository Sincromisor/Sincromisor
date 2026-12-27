package protocol

// PipelineCancelControl は同一接続内の発話または生成試行を取り消す。
type PipelineCancelControl struct {
	Control   string `msgpack:"control"`
	SessionID string `msgpack:"session_id"`
	SpeechID  int64  `msgpack:"speech_id"`
	// AttemptID はnilの場合に発話全体を対象とする。
	AttemptID *int64 `msgpack:"attempt_id"`
	Reason    string `msgpack:"reason"`
}

// Matches は対象の発話と試行を照合する。
func (c PipelineCancelControl) Matches(speechID, attemptID int64) bool {
	return c.SpeechID == speechID && (c.AttemptID == nil || *c.AttemptID == attemptID)
}

// EncodePipelineCancelControl は制御値を検証して符号化する。
func EncodePipelineCancelControl(value PipelineCancelControl) ([]byte, error) {
	if value.Control != "cancel" || value.SessionID == "" || value.SpeechID < 0 || (value.AttemptID != nil && *value.AttemptID < 1) {
		return nil, fieldError("PipelineCancelControl", "control", "invalid cancel identity")
	}
	switch value.Reason {
	case "barge_in", "superseded", "client_cancel":
	default:
		return nil, fieldError("PipelineCancelControl", "reason", "invalid reason")
	}
	return encode("PipelineCancelControl", value)
}

// DecodePipelineCancelControl は必須キー、値域と接続IDを厳格に検証する。
func DecodePipelineCancelControl(payload []byte, sessionID string) (PipelineCancelControl, error) {
	const model = "PipelineCancelControl"
	root, err := decodeRoot(model, payload)
	var value PipelineCancelControl
	if err != nil {
		return value, err
	}
	if len(root) != 5 {
		return value, fieldError(model, "control", "unexpected fields")
	}
	if value.Control, err = requiredString(root, model, "control"); err != nil {
		return value, err
	}
	if value.SessionID, err = requiredString(root, model, "session_id"); err != nil {
		return value, err
	}
	if value.SpeechID, err = requiredInt64(root, model, "speech_id"); err != nil {
		return value, err
	}
	if value.AttemptID, err = requiredOptionalInt64(root, model, "attempt_id"); err != nil {
		return value, err
	}
	if value.Reason, err = requiredString(root, model, "reason"); err != nil {
		return value, err
	}
	if value.SessionID != sessionID {
		return value, fieldError(model, "session_id", "session differs")
	}
	_, err = EncodePipelineCancelControl(value)
	return value, err
}
