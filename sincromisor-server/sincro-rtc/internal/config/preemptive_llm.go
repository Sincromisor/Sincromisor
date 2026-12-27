package config

import (
	"fmt"
	"os"
	"strings"
)

const (
	// DefaultPreemptiveLLMEnabled はGPU資源制約環境での安全側運用を優先した既定の無効値である。
	DefaultPreemptiveLLMEnabled = false
	// DefaultPreemptiveLLMMaxConcurrent はllama-server既定1スロット構成に合わせたプロセス全体の同時投機上限である。
	DefaultPreemptiveLLMMaxConcurrent = 1
	// MinPreemptiveLLMMaxConcurrent は同時投機上限の最小値である。
	MinPreemptiveLLMMaxConcurrent = 1
	// MaxPreemptiveLLMMaxConcurrent は同時投機上限の最大値である。
	MaxPreemptiveLLMMaxConcurrent = 16
	// DefaultPreemptiveLLMPauseMS は暫定認識後に発話休止とみなして投機を開始する待機時間（ms）の既定値である。
	DefaultPreemptiveLLMPauseMS = 250
	// MinPreemptiveLLMPauseMS は休止待機時間の下限（ms）である。
	MinPreemptiveLLMPauseMS = 50
	// MaxPreemptiveLLMPauseMS は休止待機時間の上限（ms）である。
	MaxPreemptiveLLMPauseMS = 2000
)

// PreemptiveLLMConfig はオプトイン制御と資源上限を備えた投機的LLM生成の設定を保持する。
type PreemptiveLLMConfig struct {
	// Enabled はchatモードでの投機的LLM生成を有効にするかを表す。既定はfalse。
	Enabled bool
	// MaxConcurrent はプロセス全体で同時に許可する投機的LLM生成の上限数である。
	MaxConcurrent int
	// PauseMS は暫定認識の到着後、新規抽出差分がない休止期間として投機を開始する待機時間（ms）である。
	PauseMS int
}

// Validate は起動時に指定された投機的LLM生成設定が安全な範囲に収まるかを検証する。
func (c PreemptiveLLMConfig) Validate() error {
	if c.MaxConcurrent < MinPreemptiveLLMMaxConcurrent || c.MaxConcurrent > MaxPreemptiveLLMMaxConcurrent {
		return &FlagError{
			"preemptive-llm-max-concurrent",
			fmt.Errorf("preemptive-llm-max-concurrent must be between %d and %d", MinPreemptiveLLMMaxConcurrent, MaxPreemptiveLLMMaxConcurrent),
		}
	}
	if c.PauseMS < MinPreemptiveLLMPauseMS || c.PauseMS > MaxPreemptiveLLMPauseMS {
		return &FlagError{
			"preemptive-llm-pause-ms",
			fmt.Errorf("preemptive-llm-pause-ms must be between %d and %d", MinPreemptiveLLMPauseMS, MaxPreemptiveLLMPauseMS),
		}
	}
	return nil
}

// preemptiveLLMEnvArgs は明示的なCLIフラグより低い優先順位で環境変数から投機的LLM設定を補う。
func preemptiveLLMEnvArgs(cli []string) []string {
	var args []string
	pairs := [][2]string{
		{"SINCRO_PREEMPTIVE_LLM_ENABLED", "preemptive-llm-enabled"},
		{"SINCRO_PREEMPTIVE_LLM_MAX_CONCURRENT", "preemptive-llm-max-concurrent"},
		{"SINCRO_PREEMPTIVE_LLM_PAUSE_MS", "preemptive-llm-pause-ms"},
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
