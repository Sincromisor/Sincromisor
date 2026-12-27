package config

import (
	"errors"
	"testing"
)

func TestExtractorSilenceConfigDefaultsFlagsAndEnv(t *testing.T) {
	frontendDir := t.TempDir()

	baseArgs := func(extra ...string) []string {
		args := append([]string{"--frontend-dir", frontendDir}, networkArgs(t)...)
		return append(args, extra...)
	}

	t.Run("defaults", func(t *testing.T) {
		t.Setenv("SINCRO_EXTRACTOR_CHAT_MAX_SILENCE_MS", "")
		t.Setenv("SINCRO_EXTRACTOR_SINCRO_MAX_SILENCE_MS", "")
		cfg, err := Load(baseArgs())
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.ExtractorSilence.ChatMS != DefaultExtractorChatMaxSilenceMS ||
			cfg.ExtractorSilence.SincroMS != DefaultExtractorSincroMaxSilenceMS {
			t.Fatalf("ExtractorSilence = %+v; want chat=%d sincro=%d",
				cfg.ExtractorSilence, DefaultExtractorChatMaxSilenceMS, DefaultExtractorSincroMaxSilenceMS)
		}
	})

	t.Run("env fallback and flag override", func(t *testing.T) {
		t.Setenv("SINCRO_EXTRACTOR_CHAT_MAX_SILENCE_MS", "750")
		t.Setenv("SINCRO_EXTRACTOR_SINCRO_MAX_SILENCE_MS", "550")
		cfg, err := Load(baseArgs("--extractor-chat-max-silence-ms", "850"))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.ExtractorSilence.ChatMS != 850 || cfg.ExtractorSilence.SincroMS != 550 {
			t.Fatalf("ExtractorSilence = %+v; want chat=850 sincro=550", cfg.ExtractorSilence)
		}
	})

	for _, tc := range []struct {
		name     string
		args     []string
		wantFlag string
	}{
		{name: "chat zero", args: []string{"--extractor-chat-max-silence-ms", "0"}, wantFlag: "extractor-chat-max-silence-ms"},
		{name: "chat over limit", args: []string{"--extractor-chat-max-silence-ms", "3001"}, wantFlag: "extractor-chat-max-silence-ms"},
		{name: "sincro negative", args: []string{"--extractor-sincro-max-silence-ms", "-1"}, wantFlag: "extractor-sincro-max-silence-ms"},
		{name: "sincro over limit", args: []string{"--extractor-sincro-max-silence-ms", "3001"}, wantFlag: "extractor-sincro-max-silence-ms"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("SINCRO_EXTRACTOR_CHAT_MAX_SILENCE_MS", "")
			t.Setenv("SINCRO_EXTRACTOR_SINCRO_MAX_SILENCE_MS", "")
			_, err := Load(baseArgs(tc.args...))
			var flagErr *FlagError
			if !errors.As(err, &flagErr) || flagErr.Name != tc.wantFlag {
				t.Fatalf("Load() error = %v; want FlagError(%q)", err, tc.wantFlag)
			}
		})
	}
}
