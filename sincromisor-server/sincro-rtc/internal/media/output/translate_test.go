package output

import "testing"

func TestTranslateFramesCarryAndPad(t *testing.T) {
	var frames TranslateFrames
	frames.Append(make([]byte, 480))
	if frames.Frame(false) != nil {
		t.Fatal("partial frame consumed")
	}
	frames.Append(make([]byte, 480))
	if len(frames.Frame(false)) != 960 {
		t.Fatal("complete frame missing")
	}
	frames.Append([]byte{1, 0})
	frame := frames.Frame(true)
	if len(frame) != 960 || frame[1] != 1 || frame[2] != 0 || frames.Frame(true) != nil {
		t.Fatal("incorrect padding")
	}
}
