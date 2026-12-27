package config

import (
	"errors"
	"fmt"
	"os"
	"strings"
)

const (
	// DefaultExtractorChatMaxSilenceMS はchatモードでSmart Turnの初回判定を始める非発話待機時間の既定値（ms）である。
	DefaultExtractorChatMaxSilenceMS = 800
	// DefaultExtractorSincroMaxSilenceMS はsincroモードでSmart Turnの初回判定を始める非発話待機時間の既定値（ms）である。
	DefaultExtractorSincroMaxSilenceMS = 600
	// MinExtractorMaxSilenceMS はSpeechExtractorのTurnStateが受理する非発話待機時間の下限（ms）である。
	MinExtractorMaxSilenceMS = 1
	// MaxExtractorMaxSilenceMS はSpeechExtractorの無音上限と一致する非発話待機時間の上限（ms）である。
	MaxExtractorMaxSilenceMS = 3000
)

// ExtractorSilenceConfig は会話モードごとのSmart Turn初回判定待ち時間（ms）を保持する。
// ゼロ値フィールドはそれぞれ既定値（chat=800ms, sincro=600ms）として扱う。
type ExtractorSilenceConfig struct {
	ChatMS   int
	SincroMS int
}

// Validate は起動時に指定された待機時間がSpeechExtractorの安全範囲（1..3000ms）に収まるかを検証する。
func (c ExtractorSilenceConfig) Validate() error {
	if c.ChatMS < MinExtractorMaxSilenceMS || c.ChatMS > MaxExtractorMaxSilenceMS {
		return &FlagError{
			"extractor-chat-max-silence-ms",
			fmt.Errorf("extractor-chat-max-silence-ms must be between %d and %d", MinExtractorMaxSilenceMS, MaxExtractorMaxSilenceMS),
		}
	}
	if c.SincroMS < MinExtractorMaxSilenceMS || c.SincroMS > MaxExtractorMaxSilenceMS {
		return &FlagError{
			"extractor-sincro-max-silence-ms",
			fmt.Errorf("extractor-sincro-max-silence-ms must be between %d and %d", MinExtractorMaxSilenceMS, MaxExtractorMaxSilenceMS),
		}
	}
	return nil
}

// ForMode は会話モードに対応するmax_silence_ms（ms）を返す。未指定（0）は既定値へ補完する。
func (c ExtractorSilenceConfig) ForMode(talkMode string) (int, error) {
	switch talkMode {
	case "chat":
		if c.ChatMS == 0 {
			return DefaultExtractorChatMaxSilenceMS, nil
		}
		if err := ValidateExtractorMaxSilenceMS(c.ChatMS); err != nil {
			return 0, err
		}
		return c.ChatMS, nil
	case "sincro":
		if c.SincroMS == 0 {
			return DefaultExtractorSincroMaxSilenceMS, nil
		}
		if err := ValidateExtractorMaxSilenceMS(c.SincroMS); err != nil {
			return 0, err
		}
		return c.SincroMS, nil
	default:
		return 0, errors.New("extractor talk mode must be chat or sincro")
	}
}

// ValidateExtractorMaxSilenceMS はSpeechExtractorへ渡すmax_silence_msが安全範囲（1..3000ms）かを検証する。
func ValidateExtractorMaxSilenceMS(ms int) error {
	if ms < MinExtractorMaxSilenceMS || ms > MaxExtractorMaxSilenceMS {
		return fmt.Errorf("extractor max_silence_ms must be between %d and %d", MinExtractorMaxSilenceMS, MaxExtractorMaxSilenceMS)
	}
	return nil
}

// extractorSilenceEnvArgs は明示的なCLIフラグより低い優先順位で環境変数から待機時間設定を補う。
func extractorSilenceEnvArgs(cli []string) []string {
	var args []string
	pairs := [][2]string{
		{"SINCRO_EXTRACTOR_CHAT_MAX_SILENCE_MS", "extractor-chat-max-silence-ms"},
		{"SINCRO_EXTRACTOR_SINCRO_MAX_SILENCE_MS", "extractor-sincro-max-silence-ms"},
	}
	for _, pair := range pairs {
		explicit := false
		for _, arg := range cli {
			key, _, _ := strings.Cut(strings.TrimLeft(arg, "-"), "=")
			if strings.HasPrefix(arg, "-") && key == pair[1] {
				explicit = true
				break
			}
		}
		if value, ok := os.LookupEnv(pair[0]); ok && value != "" && !explicit {
			args = append(args, "--"+pair[1]+"="+value)
		}
	}
	return args
}
