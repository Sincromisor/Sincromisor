package render

import (
	"fmt"
	"io"
	"maps"
	"sincromisor/config/internal/schema"
	"slices"
	"strings"
)

// Diff は変わった項目と切替順序だけを案内し、秘密値や任意の独自値を表示しない。
func (s Snapshot) Diff(w io.Writer, next Snapshot) {
	a, b := s.Values, next.Values
	keys := maps.Clone(a)
	maps.Copy(keys, b)
	before, after := s.Secrets(), next.Secrets()
	for _, k := range slices.Sorted(maps.Keys(keys)) {
		x, old := a[k]
		y, now := b[k]
		if old == now && x == y {
			continue
		}
		_, p := before[k]
		_, q := after[k]
		f := schema.Fields[k]
		if p || q || f.Kind == "" || f.Kind == "url" || f.Kind == "string" {
			fmt.Fprintln(w, k, "変更")
		} else {
			fmt.Fprintf(w, "%s: %q → %q\n", k, x, y)
		}
	}
	for _, f := range schema.Files {
		if !maps.Equal(s.Files[f], next.Files[f]) || s.Files[f] == nil {
			fmt.Fprintln(w, "更新", next.path(f))
		}
	}
	if !maps.Equal(before, after) {
		fmt.Fprintln(w, "認証情報の変更は S3、AgentServer と利用側で揃え、初期化処理を含め再作成してください。")
	}
	if len(a) > 0 {
		switchGuide(w, a, b)
	}
	fmt.Fprintln(w, "反映後の確認と再作成: docker compose config --quiet && docker compose up -d")
}

func switchGuide(w io.Writer, a, b schema.Values) {
	changed := func(k string) bool { return a.Get("SINCRO_"+k) != b.Get("SINCRO_"+k) }
	stop := func(names string) { fmt.Fprintln(w, "旧設定で停止: docker compose stop", names) }
	if changed("LLM_ENGINE") && a.Has("chat") && a.Get("SINCRO_LLM_ENGINE") == "llama" {
		stop("consul-chat-registrar llama-server")
		fmt.Fprintln(w, "登録解除: docker compose exec consul-agent consul services deregister -id=llama-server")
	}
	if b.Has("chat") && b.Get("SINCRO_LLM_ENGINE") == "llama" && (changed("LLM_ENGINE") || changed("LLAMA_MODEL_FILE")) {
		fmt.Fprintln(w, "モデル事前取得: docker compose run --rm llama-model-initializer")
	}
	if changed("RECOGNIZER_LAYOUT") && a.Has("recognizer") {
		if a.Get("SINCRO_RECOGNIZER_LAYOUT") == "current" {
			stop("speech-recognizer")
		} else {
			stop("speech-recognizer-cpu")
		}
	}
	if changed("SYNTHESIZER_ENGINE") && a.Has("synthesizer") {
		stop("voice-synthesizer")
		if a.Get("SINCRO_SYNTHESIZER_ENGINE") == "voicevox" && !b.Has("analyzer") {
			stop("japanese-analyzer sincro-voicevox")
		}
		if b.Get("SINCRO_SYNTHESIZER_ENGINE") == "irodori" {
			fmt.Fprintln(w, "モデル事前配置: documents/design/infrastructure/storage.md")
		}
	}
	if a.Get("SINCRO_SYNTHESIZER_CACHE_POLICY") != "off" && b.Get("SINCRO_SYNTHESIZER_CACHE_POLICY") == "off" && a.Has("synthesizer") {
		stop("sincro-redis")
	}
	if localS3(a) && !localS3(b) {
		stop("consul-s3-registrar sincro-s3 seaweed-filer seaweed-volume seaweed-master")
	}
}
func localS3(v schema.Values) bool {
	return v.Has("s3") || NeedsS3(v) && !strings.Contains(v.Get("COMPOSE_FILE"), "distributed-remote-s3")
}
