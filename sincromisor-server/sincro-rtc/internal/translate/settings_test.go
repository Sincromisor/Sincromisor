package translate

import (
	"encoding/base64"
	"fmt"
	"testing"
)

func TestSettingsSample(t *testing.T) {
	pcm := make([]byte, 32000)
	sample := base64.StdEncoding.EncodeToString(pcm)
	settings, err := ParseSettings([]byte(fmt.Sprintf(`{"direction":"en2ja","voice_sample":%q}`, sample)))
	if err != nil || settings.VoicePreset != "custom" || len(settings.VoiceSample) != len(pcm) {
		t.Fatal("sample normalization", err)
	}
	for _, raw := range []string{
		fmt.Sprintf(`{"direction":"en2ja","voice_preset":"self","voice_sample":%q}`, sample),
		fmt.Sprintf(`{"direction":"en2ja","voice_sample":%q}`, sample+"\n"),
		`{"direction":"en2ja","voice_preset":null}`,
		`{"direction":"en2ja","voice_sample":null}`,
	} {
		if _, err := ParseSettings([]byte(raw)); err == nil {
			t.Fatal("invalid sample accepted")
		}
	}
}
