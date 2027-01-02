// Package validate は手書きと自動生成で同じ整合条件を検査する。
package validate

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"sincromisor/config/internal/model"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/schema"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Static は選択された機能に必要な設定だけを要求する。
func Static(v schema.Values) error {
	for k, x := range v {
		if err := schema.Check(k, x); err != nil {
			return err
		}
	}
	for _, p := range strings.Split(v.Get("COMPOSE_PROFILES"), ",") {
		if !slices.Contains(model.Roles, p) && !slices.Contains(strings.Fields("full primary external chat-lite sincro-lite"), p) {
			return errors.New("COMPOSE_PROFILES を確認してください")
		}
	}
	if v.Has("s3") || render.NeedsS3(v) {
		if err := s3Keys(v); err != nil {
			return err
		}
	}
	if v.Has("chat") {
		if v.Get("SINCRO_LLM_ENGINE") == "external" {
			if !schema.HTTPURL(v["SINCRO_AGENT_LLM_URL"]) || v["SINCRO_AGENT_LLM_MODEL"] == "" || v["SINCRO_AGENT_LLM_URL"] == schema.Fields["SINCRO_AGENT_LLM_URL"].Default {
				return errors.New("外部推論用に SINCRO_AGENT_LLM_URL と SINCRO_AGENT_LLM_MODEL を指定してください")
			}
		} else if err := llama(v); err != nil {
			return err
		}
	}
	if v.Has("processor") && v.Get("SINCRO_CHAT_BACKEND") == "worker" && !schema.HTTPURL(v["SINCRO_PROCESSOR_WORKER_URL"]) {
		return errors.New("SINCRO_PROCESSOR_WORKER_URL が必要です")
	}
	if v.Get("SINCRO_AUTH_MODE") == "passkey" {
		if err := passkey(v); err != nil {
			return err
		}
	}
	pub, _ := netip.ParseAddr(v.Get("SINCRO_PION_PUBLIC_IPV4"))
	bind, _ := netip.ParseAddr(v.Get("SINCRO_PION_MEDIA_BIND_HOST"))
	if pub.IsUnspecified() || !bind.IsUnspecified() && pub.IsLoopback() != bind.IsLoopback() {
		return errors.New("SINCRO_PION_PUBLIC_IPV4 と SINCRO_PION_MEDIA_BIND_HOST の到達範囲を揃えてください")
	}
	if strings.Contains(v.Get("COMPOSE_FILE"), "compose/distributed.yml") {
		return distributed(v)
	}
	return nil
}

func llama(v schema.Values) error {
	if err := llamaLimits(v); err != nil {
		return err
	}
	pairs := map[string]string{"gemma-4-E2B-it-Q4_0.gguf": "gemma-4-E2B-it", "gemma-4-E4B-it-Q4_0.gguf": "gemma-4-E4B-it", "Qwen3-14B-Q4_K_M.gguf": "Qwen3-14B"}
	name, ok := pairs[v.Get("SINCRO_LLAMA_MODEL_FILE")]
	if !ok || name != v.Get("SINCRO_AGENT_LLM_MODEL") {
		return errors.New("SINCRO_LLAMA_MODEL_FILE と SINCRO_AGENT_LLM_MODEL の組が不正です")
	}
	if v.Get("SINCRO_LLAMA_FLASH_ATTN") == "off" && !slices.Contains(strings.Fields("f32 f16 bf16"), v.Get("SINCRO_LLAMA_CACHE_TYPE_V")) {
		return errors.New("SINCRO_LLAMA_FLASH_ATTN=off では SINCRO_LLAMA_CACHE_TYPE_V を f16 等にしてください")
	}
	return nil
}

var dns = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*$`)

func passkey(v schema.Values) error {
	rp := v["SINCRO_AUTH_RP_ID"]
	if _, err := netip.ParseAddr(rp); err == nil || !dns.MatchString(rp) {
		return errors.New("SINCRO_AUTH_RP_ID は DNS 名にしてください")
	}
	for _, origin := range strings.Split(v["SINCRO_AUTH_ORIGINS"], ",") {
		u, err := url.Parse(strings.TrimSpace(origin))
		if err != nil || u.Hostname() != rp || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.Scheme != "https" && !(rp == "localhost" && u.Scheme == "http") {
			return errors.New("SINCRO_AUTH_ORIGINS と RP ID を確認してください")
		}
	}
	return nil
}

var host = regexp.MustCompile(`^[a-zA-Z0-9_.-]+$`)

// ManagementIP はホスト間通信で全インターフェースへの公開を防ぐ。
func ManagementIP(ip string) bool {
	a, err := netip.ParseAddr(ip)
	return err == nil && a.Is4() && a.IsGlobalUnicast()
}

func distributed(v schema.Values) error {
	ip := v["SINCRO_CONSUL_PUBLISH_HOST"]
	if !ManagementIP(ip) || ip != v["SINCRO_CONSUL_ADVERTISE_ADDR"] || !host.MatchString(v["SINCRO_LOG_HOST"]) {
		return errors.New("管理 IPv4、広告先、SINCRO_LOG_HOST を設定してください")
	}
	if strings.Contains(v.Get("COMPOSE_FILE"), "distributed-member") && (!ManagementIP(v["SINCRO_CONSUL_SERVER_HOST"]) || ip == v["SINCRO_CONSUL_SERVER_HOST"]) {
		return errors.New("SINCRO_CONSUL_SERVER_HOST は親の管理 IPv4 を指定してください")
	}
	if v.Has("rtc") && v["SINCRO_PION_SERVICE_BIND_HOST"] != ip {
		return errors.New("SINCRO_PION_SERVICE_BIND_HOST に管理 IP が必要です")
	}
	for name, port := range render.Endpoints(v) {
		prefix := "SINCRO_" + name + "_PUBLIC_BIND_"
		if v.Get(prefix+"HOST") != ip || v.Get(prefix+"PORT") != strconv.Itoa(port) {
			return fmt.Errorf("%sHOST/PORT を管理 IP と %d にしてください", prefix, port)
		}
	}
	if (v.Has("chat") || v.Has("processor") || v.Has("rtc")) && v["SINCRO_AGENT_ADMIN_TOKEN"] == "" {
		return errors.New("共有の SINCRO_AGENT_ADMIN_TOKEN を secrets.env に指定してください")
	}
	if v.Has("s3") || render.NeedsS3(v) {
		if v["SINCRO_S3_ACCESS_KEY"] == "" || v["SINCRO_S3_SECRET_KEY"] == "" {
			return errors.New("共通の S3 鍵を secrets.env に指定してください")
		}
		if !strings.Contains(v.Get("COMPOSE_FILE"), "distributed-remote-s3") && v["SINCRO_S3_PUBLIC_BIND_HOST"] != ip {
			return errors.New("SINCRO_S3_PUBLIC_BIND_HOST に管理 IP が必要です")
		}
	}
	return nil
}

// Current はマニフェストがあるときのみ再展開して配置も比較する。
func Current(ctx context.Context, s render.Snapshot) error {
	if s.Files[".env"] == nil {
		return errors.New(".env がありません")
	}
	if err := Static(s.Values); err != nil {
		return err
	}
	m, err := model.Load()
	if err == nil {
		expected, e := s.Plan(m, nil)
		if e != nil {
			return e
		}
		if e = s.Drift(expected); e != nil {
			return e
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if exec.CommandContext(ctx, "docker", "compose", "config", "--quiet").Run() != nil {
		return errors.New("docker compose config --quiet で構成を確認してください")
	}
	return nil
}
