package protocol

import (
	"github.com/vmihailenco/msgpack/v5"
	"testing"
)

func TestEventValidation(t *testing.T) {
	valid := map[string]any{"event_type": "text", "sequence": int64(1), "text": " text", "audio_pcm": nil, "audio_sampling_rate": nil, "late": nil, "error_code": nil}
	for _, tc := range []struct {
		key    string
		value  any
		remove bool
	}{
		{"late", nil, true}, {"sequence", true, false}, {"sequence", uint64(1 << 63), false}, {"text", []byte("text"), false}, {"text", "", false}, {"late", false, false}, {"error_code", map[string]any{}, false},
	} {
		fields := make(map[string]any)
		for k, v := range valid {
			fields[k] = v
		}
		if tc.remove {
			delete(fields, tc.key)
		} else {
			fields[tc.key] = tc.value
		}
		data, err := msgpack.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = DecodeEvent(data); err == nil {
			t.Fatal("invalid field accepted", tc.key)
		}
	}
	valid["unknown"] = map[int]string{1: "ignored"}
	data, err := msgpack.Marshal(valid)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = DecodeEvent(data); err != nil {
		t.Fatal("unknown key", err)
	}
	if _, err = DecodeEvent(append(data, 0)); err == nil {
		t.Fatal("trailing data accepted")
	}
}
