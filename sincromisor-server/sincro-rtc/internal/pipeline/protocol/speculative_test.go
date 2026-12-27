package protocol

import (
	"os"
	"testing"
)

func TestPipelineSpeculativeControlFixturesAndValidation(t *testing.T) {
	t.Run("commit fixture and roundtrip", func(t *testing.T) {
		raw, err := os.ReadFile("testdata/pipeline_commit_control.msgpack")
		if err != nil {
			t.Fatalf("read commit fixture: %v", err)
		}
		got, err := DecodePipelineCommitControl(raw, "fixture-session")
		if err != nil {
			t.Fatalf("DecodePipelineCommitControl() error = %v", err)
		}
		if got.Control != "commit" || got.SpeechID != 42 || got.AttemptID != 1 {
			t.Fatalf("got = %+v", got)
		}
		if _, err := DecodePipelineCommitControl(raw, "other-session"); err == nil {
			t.Fatal("session mismatch must fail")
		}
	})

	t.Run("speculative_failed fixture via DecodeProcessorFrame", func(t *testing.T) {
		raw, err := os.ReadFile("testdata/pipeline_speculative_failed.msgpack")
		if err != nil {
			t.Fatalf("read speculative_failed fixture: %v", err)
		}
		frame, err := DecodeProcessorFrame(raw, "fixture-session")
		if err != nil {
			t.Fatalf("DecodeProcessorFrame() error = %v", err)
		}
		if !frame.SpeculativeFailed || frame.FailureReason != "timeout" ||
			frame.ResponseMessage.SpeechID != 42 || frame.AttemptID != 1 {
			t.Fatalf("frame = %+v", frame)
		}
		if _, err := DecodeProcessorFrame(raw, "other-session"); err == nil {
			t.Fatal("session mismatch must fail")
		}
	})

	t.Run("rejects invalid control values", func(t *testing.T) {
		if _, err := EncodePipelineCommitControl(PipelineCommitControl{
			Control: "commit", SessionID: "s", SpeechID: 0, AttemptID: 0,
		}); err == nil {
			t.Fatal("attempt_id=0 must fail")
		}
		badPayload, err := encode("bad", map[string]any{
			"control": "unknown_control", "session_id": "s", "speech_id": int64(1), "attempt_id": int64(1), "reason": "timeout",
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := DecodeProcessorFrame(badPayload, "s"); err == nil {
			t.Fatal("unknown control must fail")
		}
	})
}
