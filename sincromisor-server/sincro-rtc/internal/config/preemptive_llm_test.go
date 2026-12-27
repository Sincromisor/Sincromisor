package config

import (
	"errors"
	"testing"
)

func TestPreemptiveLLMConfigDefaultsFlagsAndEnv(t *testing.T) {
	frontendDir := t.TempDir()

	baseArgs := func(extra ...string) []string {
		args := append([]string{"--frontend-dir", frontendDir}, networkArgs(t)...)
		return append(args, extra...)
	}

	t.Run("defaults", func(t *testing.T) {
		t.Setenv("SINCRO_PREEMPTIVE_LLM_ENABLED", "")
		t.Setenv("SINCRO_PREEMPTIVE_LLM_MAX_CONCURRENT", "")
		t.Setenv("SINCRO_PREEMPTIVE_LLM_PAUSE_MS", "")
		cfg, err := Load(baseArgs())
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if cfg.PreemptiveLLM.Enabled != DefaultPreemptiveLLMEnabled ||
			cfg.PreemptiveLLM.MaxConcurrent != DefaultPreemptiveLLMMaxConcurrent ||
			cfg.PreemptiveLLM.PauseMS != DefaultPreemptiveLLMPauseMS {
			t.Fatalf("PreemptiveLLM = %+v", cfg.PreemptiveLLM)
		}
	})

	t.Run("env fallback and flag override", func(t *testing.T) {
		t.Setenv("SINCRO_PREEMPTIVE_LLM_ENABLED", "true")
		t.Setenv("SINCRO_PREEMPTIVE_LLM_MAX_CONCURRENT", "2")
		t.Setenv("SINCRO_PREEMPTIVE_LLM_PAUSE_MS", "300")
		cfg, err := Load(baseArgs("--preemptive-llm-pause-ms", "400"))
		if err != nil {
			t.Fatalf("Load() error = %v", err)
		}
		if !cfg.PreemptiveLLM.Enabled || cfg.PreemptiveLLM.MaxConcurrent != 2 || cfg.PreemptiveLLM.PauseMS != 400 {
			t.Fatalf("PreemptiveLLM = %+v; want enabled=true max=2 pause=400", cfg.PreemptiveLLM)
		}
	})

	for _, tc := range []struct {
		name     string
		args     []string
		wantFlag string
	}{
		{name: "enabled invalid", args: []string{"--preemptive-llm-enabled=on"}, wantFlag: "preemptive-llm-enabled"},
		{name: "max concurrent zero", args: []string{"--preemptive-llm-max-concurrent", "0"}, wantFlag: "preemptive-llm-max-concurrent"},
		{name: "max concurrent over limit", args: []string{"--preemptive-llm-max-concurrent", "17"}, wantFlag: "preemptive-llm-max-concurrent"},
		{name: "pause too short", args: []string{"--preemptive-llm-pause-ms", "49"}, wantFlag: "preemptive-llm-pause-ms"},
		{name: "pause over limit", args: []string{"--preemptive-llm-pause-ms", "2001"}, wantFlag: "preemptive-llm-pause-ms"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("SINCRO_PREEMPTIVE_LLM_ENABLED", "")
			t.Setenv("SINCRO_PREEMPTIVE_LLM_MAX_CONCURRENT", "")
			t.Setenv("SINCRO_PREEMPTIVE_LLM_PAUSE_MS", "")
			_, err := Load(baseArgs(tc.args...))
			var flagErr *FlagError
			if !errors.As(err, &flagErr) || flagErr.Name != tc.wantFlag {
				t.Fatalf("Load() error = %v; want FlagError(%q)", err, tc.wantFlag)
			}
		})
	}
}
