// Package protocol はSpeechTranslatorのMessagePackとJSON通信境界を検証する。
package protocol

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"math"
	"unicode/utf8"

	"github.com/vmihailenco/msgpack/v5"
	"github.com/vmihailenco/msgpack/v5/msgpcode"
)

// SpeechTranslatorInitializeRequest は下流接続の初期化データである。
type SpeechTranslatorInitializeRequest struct {
	SessionID               string `msgpack:"session_id"`
	Direction               string `msgpack:"direction"`
	InputSamplingRate       int64  `msgpack:"input_sampling_rate"`
	InputSampleBytes        int64  `msgpack:"input_sample_bytes"`
	InputChannels           int64  `msgpack:"input_channels"`
	VoiceSample             []byte `msgpack:"voice_sample"`
	VoiceSampleSamplingRate *int64 `msgpack:"voice_sample_sampling_rate"`
}

// SpeechTranslatorControlRequest は話し終え制御である。
type SpeechTranslatorControlRequest struct {
	Type string `json:"type"`
}

// SpeechTranslatorEvent は接続内の下りイベントである。
type SpeechTranslatorEvent struct {
	EventType         string  `msgpack:"event_type"`
	Sequence          int64   `msgpack:"sequence"`
	Text              *string `msgpack:"text"`
	AudioPCM          []byte  `msgpack:"audio_pcm"`
	AudioSamplingRate *int64  `msgpack:"audio_sampling_rate"`
	Late              *bool   `msgpack:"late"`
	ErrorCode         *string `msgpack:"error_code"`
}

var invalid = errors.New("protocol_error")

// decodeMap は必須キー、型検査に必要な動的型、単一のMessagePack値を保持する。
func decodeMap(data []byte, keys ...string) (map[string]any, error) {
	if len(data) > 512<<10 {
		return nil, invalid
	}
	decoder := msgpack.NewDecoder(bytes.NewReader(data))
	count, err := decoder.DecodeMapLen()
	if err != nil || count < 0 || count > len(data) {
		return nil, invalid
	}
	fields := make(map[string]any, len(keys))
	known := make(map[string]bool, len(keys))
	for _, key := range keys {
		known[key] = true
	}
	for range count {
		code, err := decoder.PeekCode()
		if err != nil || !msgpcode.IsString(code) {
			return nil, invalid
		}
		key, err := decoder.DecodeString()
		if err != nil {
			return nil, invalid
		}
		if !known[key] {
			if decoder.Skip() != nil {
				return nil, invalid
			}
			continue
		}
		if _, exists := fields[key]; exists {
			return nil, invalid
		}
		value, err := decoder.DecodeInterface()
		if err != nil {
			return nil, invalid
		}
		fields[key] = value
	}
	if _, err = decoder.PeekCode(); err != io.EOF {
		return nil, invalid
	}
	for _, key := range keys {
		if _, ok := fields[key]; !ok {
			return nil, invalid
		}
	}
	return fields, nil
}
func integer(v any) (int64, bool) {
	switch n := v.(type) {
	case int8:
		return int64(n), true
	case int16:
		return int64(n), true
	case int32:
		return int64(n), true
	case int64:
		return n, true
	case uint8:
		return int64(n), true
	case uint16:
		return int64(n), true
	case uint32:
		return int64(n), true
	case uint64:
		if n <= math.MaxInt64 {
			return int64(n), true
		}
	case int:
		return int64(n), true
	}
	return 0, false
}
func equalInt(v any, want int64) bool { n, ok := integer(v); return ok && n == want }

// DecodeInitialize は初期化要求の必須値と見本の整合を確認する。
func DecodeInitialize(data []byte) (SpeechTranslatorInitializeRequest, error) {
	var result SpeechTranslatorInitializeRequest
	f, err := decodeMap(data, "session_id", "direction", "input_sampling_rate", "input_sample_bytes", "input_channels", "voice_sample", "voice_sample_sampling_rate")
	if err != nil {
		return result, err
	}
	id, ok := f["session_id"].(string)
	if !ok || id == "" || !utf8.ValidString(id) {
		return result, invalid
	}
	direction, _ := f["direction"].(string)
	switch direction {
	case "ja2en", "en2ja", "ja2ja", "en2en":
	default:
		return result, invalid
	}
	if !equalInt(f["input_sampling_rate"], 16000) || !equalInt(f["input_sample_bytes"], 2) || !equalInt(f["input_channels"], 1) {
		return result, invalid
	}
	if f["voice_sample"] != nil {
		pcm, ok := f["voice_sample"].([]byte)
		if !ok || len(pcm) < 32000 || len(pcm) > 320000 || len(pcm)%2 != 0 || !equalInt(f["voice_sample_sampling_rate"], 16000) {
			return result, invalid
		}
	} else if f["voice_sample_sampling_rate"] != nil {
		return result, invalid
	}
	result = SpeechTranslatorInitializeRequest{SessionID: id, Direction: direction, InputSamplingRate: 16000, InputSampleBytes: 2, InputChannels: 1}
	if f["voice_sample"] != nil {
		result.VoiceSample = f["voice_sample"].([]byte)
		rate := int64(16000)
		result.VoiceSampleSamplingRate = &rate
	}
	return result, nil
}

// EncodeInitialize は検証済み初期化要求を符号化する。
func EncodeInitialize(request SpeechTranslatorInitializeRequest) ([]byte, error) {
	data, err := msgpack.Marshal(request)
	if err != nil {
		return nil, invalid
	}
	if _, err = DecodeInitialize(data); err != nil {
		return nil, err
	}
	return data, nil
}

// DecodeEvent はイベントごとの必須値と排他的なペイロードを確認する。
func DecodeEvent(data []byte) (SpeechTranslatorEvent, error) {
	var result SpeechTranslatorEvent
	f, err := decodeMap(data, "event_type", "sequence", "text", "audio_pcm", "audio_sampling_rate", "late", "error_code")
	if err != nil {
		return result, err
	}
	sequence, ok := integer(f["sequence"])
	if !ok || sequence < 1 {
		return result, invalid
	}
	kind, _ := f["event_type"].(string)
	allowed := map[string]bool{}
	switch kind {
	case "ready", "done":
	case "text":
		v, ok := f["text"].(string)
		if !ok || v == "" || len(v) > 16<<10 || !utf8.ValidString(v) {
			return result, invalid
		}
		allowed["text"] = true
	case "audio":
		v, ok := f["audio_pcm"].([]byte)
		if !ok || len(v) == 0 || len(v) > 256<<10 || len(v)%2 != 0 || !equalInt(f["audio_sampling_rate"], 24000) {
			return result, invalid
		}
		allowed["audio_pcm"] = true
		allowed["audio_sampling_rate"] = true
	case "late":
		if _, ok := f["late"].(bool); !ok {
			return result, invalid
		}
		allowed["late"] = true
	case "error":
		code, ok := f["error_code"].(string)
		if !ok {
			return result, invalid
		}
		switch code {
		case "invalid_request", "translator_busy", "engine_error", "protocol_error", "translator_unavailable", "session_timeout":
		default:
			return result, invalid
		}
		allowed["error_code"] = true
	default:
		return result, invalid
	}
	for _, key := range []string{"text", "audio_pcm", "audio_sampling_rate", "late", "error_code"} {
		if !allowed[key] && f[key] != nil {
			return result, invalid
		}
	}
	result.EventType = kind
	result.Sequence = sequence
	switch kind {
	case "text":
		v := f["text"].(string)
		result.Text = &v
	case "audio":
		result.AudioPCM = f["audio_pcm"].([]byte)
		rate := int64(24000)
		result.AudioSamplingRate = &rate
	case "late":
		v := f["late"].(bool)
		result.Late = &v
	case "error":
		v := f["error_code"].(string)
		result.ErrorCode = &v
	}
	return result, nil
}

// EncodeEvent は検証済みイベントを符号化する。
func EncodeEvent(event SpeechTranslatorEvent) ([]byte, error) {
	data, err := msgpack.Marshal(event)
	if err != nil {
		return nil, invalid
	}
	if _, err = DecodeEvent(data); err != nil {
		return nil, err
	}
	return data, nil
}

// DecodeControl は1KiB以内の厳格なfinishメッセージを受理する。
func DecodeControl(data []byte) (SpeechTranslatorControlRequest, error) {
	var result SpeechTranslatorControlRequest
	if len(data) > 1024 {
		return result, invalid
	}
	fields, err := DecodeJSONObject(data)
	if err != nil || len(fields) != 1 || json.Unmarshal(fields["type"], &result.Type) != nil || result.Type != "finish" {
		return result, invalid
	}
	return result, nil
}

// EncodeControl はfinishをJSONへ符号化する。
func EncodeControl(request SpeechTranslatorControlRequest) ([]byte, error) {
	if request.Type != "finish" {
		return nil, invalid
	}
	return json.Marshal(request)
}
