package validate

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"

	"sincromisor/config/internal/schema"
)

// S3 初期化が weed shell に渡せる文字だけを許す。空欄の扱いは構成に依存し、
// 単一ホストでは初期化時に生成した鍵を使えるので、分散時だけ別途必須判定する。
var s3Characters = regexp.MustCompile(`^[a-zA-Z0-9_.,/+=-]+$`)

func s3Keys(v schema.Values) error {
	for _, k := range []string{"SINCRO_S3_ACCESS_KEY", "SINCRO_S3_SECRET_KEY"} {
		if x := v[k]; x != "" && !s3Characters.MatchString(x) {
			return fmt.Errorf("%s には半角英数字と _ . , / + = - だけを使用してください", k)
		}
	}
	return nil
}

// 起動シェルは整数比較の前に符号と7桁以上の入力を拒否する。
// Atoi で数値に変換した後だけでは符号と先頭ゼロの数を判断できない。
var decimal = regexp.MustCompile(`^[0-9]{1,6}$`)

func llamaLimits(v schema.Values) error {
	limits := []struct {
		key      string
		min, max int
	}{
		{"SINCRO_LLAMA_BATCH_SIZE", 1, 65536},
		{"SINCRO_LLAMA_UBATCH_SIZE", 1, 65536},
		{"SINCRO_LLAMA_GPU_LAYERS", 0, 9999},
		{"SINCRO_LLAMA_SLEEP_IDLE_SECONDS", 0, 86400},
	}
	values := map[string]int{}
	for _, limit := range limits {
		raw := v.Get(limit.key)
		n, err := strconv.Atoi(raw)
		if err != nil || !decimal.MatchString(raw) || n < limit.min || n > limit.max {
			return fmt.Errorf("%s は %d〜%d の整数を6桁以内で指定してください", limit.key, limit.min, limit.max)
		}
		values[limit.key] = n
	}
	if values["SINCRO_LLAMA_UBATCH_SIZE"] > values["SINCRO_LLAMA_BATCH_SIZE"] {
		return errors.New("SINCRO_LLAMA_UBATCH_SIZE は SINCRO_LLAMA_BATCH_SIZE 以下にしてください")
	}
	return nil
}
