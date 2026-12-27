package config

import (
	"fmt"
	"os"
	"strings"
)

const (
	// DefaultBargeInEnabled はエコーキャンセラーが効きにくい端末での誤割り込みを防ぐ既定の無効値である。
	DefaultBargeInEnabled = false
	// DefaultBargeInMinSpeechMS は暫定認識でBarge-inを発火させるために要求する継続発話時間の既定値（ms）である。
	// SpeechExtractorの初回パケットは500msのPRE_ROLLを含むため、2パケット目以降の200ms差分1個分を下限とする。
	DefaultBargeInMinSpeechMS = 200
	// MinBargeInMinSpeechMS は継続発話時間しきい値の下限（ms）である。0は継続時間条件を課さない。
	MinBargeInMinSpeechMS = 0
	// MaxBargeInMinSpeechMS は継続発話時間しきい値の上限（ms）である。
	MaxBargeInMinSpeechMS = 5000
)

// BargeInConfig は応答生成・再生中のユーザー発話再開による割り込み停止制御の設定を保持する。
type BargeInConfig struct {
	// Enabled はchatモードでのBarge-in自動割り込みを有効にするかを表す。
	Enabled bool
	// MinSpeechMS は暫定認識による割り込み発火に必要な2パケット目以降の最小連続発話時間（ms）である。
	MinSpeechMS int
}

// Validate は起動時に指定されたBarge-in設定が安全な範囲に収まるかを検証する。
func (c BargeInConfig) Validate() error {
	if c.MinSpeechMS < MinBargeInMinSpeechMS || c.MinSpeechMS > MaxBargeInMinSpeechMS {
		return &FlagError{
			"barge-in-min-speech-ms",
			fmt.Errorf("barge-in-min-speech-ms must be between %d and %d", MinBargeInMinSpeechMS, MaxBargeInMinSpeechMS),
		}
	}
	return nil
}

// parseStrictBool は真偽値設定で"true"または"false"だけを受理し、曖昧な省略記法を拒否する。
func parseStrictBool(raw string) (bool, error) {
	switch raw {
	case "true":
		return true, nil
	case "false":
		return false, nil
	default:
		return false, fmt.Errorf("must be true or false")
	}
}

// bargeInEnvArgs は明示的なCLIフラグより低い優先順位で環境変数からBarge-in設定を補う。
func bargeInEnvArgs(cli []string) []string {
	var args []string
	pairs := [][2]string{
		{"SINCRO_BARGE_IN_ENABLED", "barge-in-enabled"},
		{"SINCRO_BARGE_IN_MIN_SPEECH_MS", "barge-in-min-speech-ms"},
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
