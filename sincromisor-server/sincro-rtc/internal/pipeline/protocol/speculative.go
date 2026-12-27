package protocol

import "bytes"

// PipelineCommitControl は確定テキスト一致時に投機的試行の採用をTextProcessorへ通知する。
type PipelineCommitControl struct {
	Control   string `msgpack:"control"`
	SessionID string `msgpack:"session_id"`
	SpeechID  int64  `msgpack:"speech_id"`
	AttemptID int64  `msgpack:"attempt_id"`
}

// PipelineSpeculativeFailed は未コミット投機試行の生成失敗を接続維持のままGoへ通知する。
type PipelineSpeculativeFailed struct {
	Control   string `msgpack:"control"`
	SessionID string `msgpack:"session_id"`
	SpeechID  int64  `msgpack:"speech_id"`
	AttemptID int64  `msgpack:"attempt_id"`
	Reason    string `msgpack:"reason"`
}

// EncodePipelineCommitControl は採用制御フレームを検証してMessagePackへ符号化する。
func EncodePipelineCommitControl(value PipelineCommitControl) ([]byte, error) {
	if value.Control != "commit" || value.SessionID == "" || value.SpeechID < 0 || value.AttemptID < 1 {
		return nil, fieldError("PipelineCommitControl", "control", "invalid commit identity")
	}
	return encode("PipelineCommitControl", value)
}

// DecodePipelineCommitControl は必須キー・値域・セッションIDを厳格に検証して復号する。
func DecodePipelineCommitControl(payload []byte, sessionID string) (PipelineCommitControl, error) {
	const model = "PipelineCommitControl"
	root, err := decodeRoot(model, payload)
	var value PipelineCommitControl
	if err != nil {
		return value, err
	}
	if len(root) != 4 {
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
	if value.AttemptID, err = requiredInt64(root, model, "attempt_id"); err != nil {
		return value, err
	}
	if value.SessionID != sessionID {
		return value, fieldError(model, "session_id", "session differs")
	}
	_, err = EncodePipelineCommitControl(value)
	return value, err
}

// DecodePipelineSpeculativeFailed は投機失敗制御フレームの必須キー・値域・理由語彙を検証して復号する。
func DecodePipelineSpeculativeFailed(payload []byte, sessionID string) (PipelineSpeculativeFailed, error) {
	root, err := decodeRoot("PipelineSpeculativeFailed", payload)
	if err != nil {
		return PipelineSpeculativeFailed{}, err
	}
	return decodePipelineSpeculativeFailedMap(root, sessionID)
}

func decodePipelineSpeculativeFailedMap(root map[string]any, sessionID string) (PipelineSpeculativeFailed, error) {
	const model = "PipelineSpeculativeFailed"
	var value PipelineSpeculativeFailed
	var err error
	if len(root) != 5 {
		return value, fieldError(model, "control", "unexpected fields")
	}
	if value.Control, err = requiredString(root, model, "control"); err != nil {
		return value, err
	}
	if value.Control != "speculative_failed" {
		return value, fieldError(model, "control", "invalid control")
	}
	if value.SessionID, err = requiredString(root, model, "session_id"); err != nil {
		return value, err
	}
	if value.SessionID == "" || (sessionID != "" && value.SessionID != sessionID) {
		return value, fieldError(model, "session_id", "session differs")
	}
	if value.SpeechID, err = requiredInt64(root, model, "speech_id"); err != nil {
		return value, err
	}
	if value.SpeechID < 0 {
		return value, fieldError(model, "speech_id", "must be nonnegative")
	}
	if value.AttemptID, err = requiredInt64(root, model, "attempt_id"); err != nil {
		return value, err
	}
	if value.AttemptID < 1 {
		return value, fieldError(model, "attempt_id", "must be positive")
	}
	if value.Reason, err = requiredString(root, model, "reason"); err != nil {
		return value, err
	}
	switch value.Reason {
	case "timeout", "remote_error", "remote_abort", "invalid_stream", "unexpected_eof", "failed":
	default:
		return value, fieldError(model, "reason", "invalid speculative failure reason")
	}
	return value, nil
}

// DecodeProcessorFrame はTextProcessorからの通常結果とspeculative_failed制御フレームを
// 単一の受信順で判別復号する。未知controlやsession不一致は復号エラーとして接続異常にする。
func DecodeProcessorFrame(payload []byte, sessionID string) (ProcessorResult, error) {
	root, err := decodeRoot("ProcessorResult", payload)
	if err != nil {
		return ProcessorResult{}, err
	}
	if _, isControl := root["control"]; isControl {
		failed, err := decodePipelineSpeculativeFailedMap(root, sessionID)
		if err != nil {
			return ProcessorResult{}, err
		}
		return ProcessorResult{
			AttemptID:         failed.AttemptID,
			SessionID:         failed.SessionID,
			ResponseMessage:   ChatMessage{SpeechID: failed.SpeechID},
			SpeculativeFailed: true,
			FailureReason:     failed.Reason,
		}, nil
	}
	result, err := decodeProcessorResult(root)
	if err != nil {
		return ProcessorResult{}, err
	}
	result.Raw = bytes.Clone(payload)
	return result, nil
}
