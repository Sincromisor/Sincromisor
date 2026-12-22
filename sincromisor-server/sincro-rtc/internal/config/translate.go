package config

import (
	"errors"
	"os"
	"strings"
)

// TranslateConfig は翻訳の提供判定と下流接続先を保持する。
type TranslateConfig struct {
	Mode string
	Host string
	Port uint
}

func (c TranslateConfig) validate() error {
	switch c.Mode {
	case "off", "auto", "on":
	default:
		return &FlagError{"translate-mode", errors.New("invalid translate mode")}
	}
	if err := validateHost(c.Host); err != nil {
		return &FlagError{"translator-host", err}
	}
	if c.Port == 0 || c.Port > 65535 {
		return &FlagError{"translator-port", errors.New("invalid translator port")}
	}
	return nil
}

// 環境変数は明示的なフラグより低い優先順位で適用する。
func translateEnvArgs(cli []string) []string {
	var args []string
	for _, pair := range [][2]string{{"SINCRO_TRANSLATE_MODE", "translate-mode"}, {"SINCRO_TRANSLATOR_HOST", "translator-host"}, {"SINCRO_TRANSLATOR_PORT", "translator-port"}} {
		explicit := false
		for _, arg := range cli {
			key, _, _ := strings.Cut(strings.TrimLeft(arg, "-"), "=")
			if strings.HasPrefix(arg, "-") && key == pair[1] {
				explicit = true
				break
			}
		}
		if value, ok := os.LookupEnv(pair[0]); ok && !explicit {
			args = append(args, "--"+pair[1]+"="+value)
		}
	}
	return args
}
