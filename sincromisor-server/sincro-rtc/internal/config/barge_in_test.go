package config

import (
	"errors"
	"testing"
)

func TestBargeInConfigDefaultsFlagsAndEnv(t *testing.T) {
	frontendDir := t.TempDir()

	baseArgs := func(extra ...string) []string {
		args := append([]string{"--frontend-dir", frontendDir}, networkArgs(t)...)
		return append(args, extra...)
	}

	t.Run("defaults", func(t *testing.T) {
		t.Setenv("SINCRO_BARGE_IN_ENABLED", "")
		t.Setenv("SINCRO_BARGE_IN_MIN_SPEECH_MS", "")
		cfg, err := Load(baseArgs())
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.BargeIn.Enabled != DefaultBargeInEnabled ||
			cfg.BargeIn.MinSpeechMS != DefaultBargeInMinSpeechMS {
			t.Fatalf("BargeIn = %+v; want enabled=%v minSpeechMS=%d",
				cfg.BargeIn, DefaultBargeInEnabled, DefaultBargeInMinSpeechMS)
		}
	})

	t.Run("env fallback and flag override", func(t *testing.T) {
		t.Setenv("SINCRO_BARGE_IN_ENABLED", "true")
		t.Setenv("SINCRO_BARGE_IN_MIN_SPEECH_MS", "350")
		cfg, err := Load(baseArgs("--barge-in-min-speech-ms", "450"))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if !cfg.BargeIn.Enabled || cfg.BargeIn.MinSpeechMS != 450 {
			t.Fatalf("BargeIn = %+v; want enabled=true minSpeechMS=450", cfg.BargeIn)
		}
	})

	for _, tc := range []struct {
		name     string
		args     []string
		wantFlag string
	}{
		{name: "enabled invalid string", args: []string{"--barge-in-enabled=yes"}, wantFlag: "barge-in-enabled"},
		{name: "enabled numeric", args: []string{"--barge-in-enabled=1"}, wantFlag: "barge-in-enabled"},
		{name: "min speech negative", args: []string{"--barge-in-min-speech-ms", "-1"}, wantFlag: "barge-in-min-speech-ms"},
		{name: "min speech over limit", args: []string{"--barge-in-min-speech-ms", "5001"}, wantFlag: "barge-in-min-speech-ms"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("SINCRO_BARGE_IN_ENABLED", "")
			t.Setenv("SINCRO_BARGE_IN_MIN_SPEECH_MS", "")
			_, err := Load(baseArgs(tc.args...))
			var flagErr *FlagError
			if !errors.As(err, &flagErr) || flagErr.Name != tc.wantFlag {
				t.Fatalf("Load() error = %v; want FlagError(%q)", err, tc.wantFlag)
			}
		})
	}
}
