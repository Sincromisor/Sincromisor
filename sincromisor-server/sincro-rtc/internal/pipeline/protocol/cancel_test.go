package protocol

import (
	"os"
	"testing"
)

func TestCancelControlFixture(t *testing.T) {
	payload, err := os.ReadFile("testdata/pipeline_cancel_control.msgpack")
	if err != nil {
		t.Fatal(err)
	}
	control, err := DecodePipelineCancelControl(payload, "fixture-session")
	if err != nil {
		t.Fatal(err)
	}
	if !control.Matches(42, 1) || control.Matches(42, 2) {
		t.Fatalf("unexpected target: %+v", control)
	}
	if _, err := DecodePipelineCancelControl(payload, "wrong"); err == nil {
		t.Fatal("session mismatch accepted")
	}
}
