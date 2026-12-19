package translate

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/translate/protocol"
)

// Settings は初回Offerで確定する方向と声色見本を保持する。
// VoiceSampleは16kHzモノラルs16le PCMであり、nilは自分の声を使用することを表す。
type Settings struct {
	Direction   string
	VoicePreset string
	VoiceSample []byte
}

// ParseSettings は省略とnullを区別し、初回Offerの設定を正規化する。
func ParseSettings(raw json.RawMessage) (Settings, error) {
	invalid := errors.New("invalid translate settings")
	settings := Settings{Direction: "ja2en", VoicePreset: "self"}
	if raw == nil {
		return settings, nil
	}
	fields, err := protocol.DecodeJSONObject(raw)
	if err != nil {
		return Settings{}, invalid
	}
	settings.Direction = ""
	if json.Unmarshal(fields["direction"], &settings.Direction) != nil {
		return Settings{}, invalid
	}
	switch settings.Direction {
	case "ja2en", "en2ja", "ja2ja", "en2en":
	default:
		return Settings{}, invalid
	}
	for key := range fields {
		switch key {
		case "direction", "voice_preset", "voice_sample":
		default:
			return Settings{}, invalid
		}
	}
	if value, ok := fields["voice_sample"]; ok {
		var sample string
		if json.Unmarshal(value, &sample) != nil || strings.ContainsAny(sample, " \r\n\t") {
			return Settings{}, invalid
		}
		pcm, err := base64.StdEncoding.Strict().DecodeString(sample)
		if err != nil || len(pcm) < 32000 || len(pcm) > 320000 || len(pcm)%2 != 0 {
			return Settings{}, invalid
		}
		settings.VoiceSample = pcm
		settings.VoicePreset = "custom"
	}
	if value, ok := fields["voice_preset"]; ok {
		settings.VoicePreset = ""
		if json.Unmarshal(value, &settings.VoicePreset) != nil {
			return Settings{}, invalid
		}
	}
	switch settings.VoicePreset {
	case "self":
		if settings.VoiceSample != nil {
			return Settings{}, invalid
		}
	case "female", "male", "custom":
		if settings.VoiceSample == nil {
			return Settings{}, invalid
		}
	default:
		return Settings{}, invalid
	}
	return settings, nil
}
