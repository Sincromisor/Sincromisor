package validate

import (
	"strings"
	"testing"

	"sincromisor/config/internal/schema"
)

func TestStartupLimits(t *testing.T) {
	for _, v := range []schema.Values{
		{"SINCRO_LLAMA_BATCH_SIZE": "128", "SINCRO_LLAMA_UBATCH_SIZE": "129"},
		{"SINCRO_LLAMA_BATCH_SIZE": "65537"},
		{"SINCRO_LLAMA_GPU_LAYERS": "10000"},
		{"SINCRO_LLAMA_SLEEP_IDLE_SECONDS": "86401"},
		{"SINCRO_LLAMA_BATCH_SIZE": "+512"},
		{"SINCRO_LLAMA_UBATCH_SIZE": "0000123"},
	} {
		if Static(v) == nil {
			t.Errorf("範囲外を受理 %v", v)
		}
	}
	for _, v := range []schema.Values{
		{"SINCRO_LLAMA_BATCH_SIZE": "65536", "SINCRO_LLAMA_UBATCH_SIZE": "65536", "SINCRO_LLAMA_GPU_LAYERS": "9999", "SINCRO_LLAMA_SLEEP_IDLE_SECONDS": "86400"},
		{"COMPOSE_PROFILES": "rtc", "SINCRO_LLAMA_GPU_LAYERS": "10000"},
		{"SINCRO_S3_SECRET_KEY": "Abc_.,/+=-9"},
		{"COMPOSE_PROFILES": "sincro-lite", "SINCRO_RECOGNIZER_STORAGE": "off", "SINCRO_SYNTHESIZER_CACHE_POLICY": "off", "SINCRO_S3_SECRET_KEY": "unused value"},
	} {
		if err := Static(v); err != nil {
			t.Error(err)
		}
	}
}

func TestInvalidS3Key(t *testing.T) {
	for _, key := range []string{"SINCRO_S3_ACCESS_KEY", "SINCRO_S3_SECRET_KEY"} {
		const invalid = "fixture invalid"
		err := Static(schema.Values{key: invalid})
		if err == nil || !strings.Contains(err.Error(), key) || strings.Contains(err.Error(), invalid) {
			t.Error("秘密値を伏せて設定名を通知できない", key)
		}
	}
}
