package doctor

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net"
	"net/url"
	"sincromisor/config/internal/render"
	"slices"
	"strings"
	"time"
)

const distributedGuide = "documents/guides/distributed-deployment.md"

func reachable(ctx context.Context, addr string) bool {
	dialer := net.Dialer{Timeout: 2 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

func (d *checks) external(ctx context.Context) {
	v := d.Values
	for key, enabled := range map[string]bool{"SINCRO_AGENT_LLM_URL": v.Has("chat") && v.Get("SINCRO_LLM_ENGINE") == "external", "SINCRO_PROCESSOR_WORKER_URL": v.Has("processor") && v.Get("SINCRO_CHAT_BACKEND") == "worker"} {
		if !enabled {
			continue
		}
		u, err := url.Parse(v.Get(key))
		ok := false
		if err == nil && u.Hostname() != "" {
			port := u.Port()
			if port == "" {
				port = u.Scheme
			}
			ok = d.dial(ctx, net.JoinHostPort(u.Hostname(), port))
		}
		d.add(key, ok, "FAIL", "接続先と経路を確認。docker compose config --quiet")
	}
}

type registration struct {
	Node    struct{ Node string }
	Service struct {
		Address string
		Port    int
	}
	Checks []struct{ Status string }
}

func (r registration) passing() bool {
	return !slices.ContainsFunc(r.Checks, func(c struct{ Status string }) bool { return c.Status != "passing" })
}

// Consul HTTP はホストへ公開しない。チェック本文や環境変数は出力に含めない。
func (d *checks) api(ctx context.Context, path string, target any) bool {
	raw, err := d.run(ctx, "docker", "compose", "exec", "-T", "consul-agent", "wget", "-qO-", "http://127.0.0.1:8500/v1/"+path)
	return err == nil && json.Unmarshal([]byte(raw), target) == nil
}

var names = map[string]string{"sincro-frontend": "SincroFrontend", "sincro-rtc": "RTCSignalingServer", "speech-extractor": "SpeechExtractor", "speech-recognizer": "SpeechRecognizer", "speech-recognizer-cpu": "SpeechRecognizerCPU", "speech-translator": "SpeechTranslator", "text-processor": "TextProcessor", "voice-synthesizer": "VoiceSynthesizer", "japanese-analyzer": "JapaneseAnalyzer", "sincro-s3": "SincroS3", "sincro-redis": "SincroRedis", "sincro-voicevox": "SincroVoiceVox", "agent-server": "AgentServer", "llama-server": "LlamaServer", "victoria-logs": "SincroLogs", "log-observer": "SincroLogObserver", "vector": "SincroLogCollector", "log-router": "SincroLogRouter"}

func (d *checks) consul(ctx context.Context) {
	catalog := map[string][]string{}
	ok := d.api(ctx, "catalog/services", &catalog)
	d.add("Consul 一覧", ok && len(catalog) > 0, "FAIL", "docker compose exec -T consul-agent consul catalog services")
	if d.options.Distributed {
		d.members(ctx)
	}
	entries := map[string][]registration{}
	for _, name := range slices.Sorted(maps.Keys(catalog)) {
		var rows []registration
		ok := d.api(ctx, "health/service/"+url.PathEscape(name), &rows)
		d.add("Consul "+name, ok && len(rows) > 0, "FAIL", distributedGuide)
		for _, r := range rows {
			d.add(name+" "+r.Node.Node, r.passing(), "FAIL", "異常な登録を確認。docker compose exec -T consul-agent consul members")
		}
		entries[name] = rows
	}
	for service := range d.project.Services {
		name := names[service]
		if name == "" {
			continue
		}
		if _, ok := d.project.Services["consul-chat-registrar"]; !ok && (service == "agent-server" || service == "llama-server") {
			continue
		}
		d.local(ctx, service, entries[name])
	}
	if d.options.Distributed {
		d.downstream(ctx, entries)
	}
}

func (d *checks) local(ctx context.Context, service string, rows []registration) {
	found := false
	for _, r := range rows {
		if r.Node.Node != "agent-"+d.Values.Get("SINCRO_LOG_HOST") {
			continue
		}
		found = true
		if service == "sincro-frontend" || service == "sincro-rtc" && d.Values["SINCRO_CONSUL_PUBLISH_HOST"] == "" {
			id := d.states[service].ID
			ip, err := d.run(ctx, "docker", "inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}", id)
			d.add("登録 IP "+service, err == nil && slices.Contains(strings.Fields(ip), r.Service.Address), "FAIL", "再登録。docker compose up -d --force-recreate "+service)
		}
		if d.options.Distributed {
			for _, p := range d.project.Services[service].Ports {
				if p.IP != d.Values["SINCRO_CONSUL_PUBLISH_HOST"] || p.Protocol != "tcp" {
					continue
				}
				ok := r.Service.Address == p.IP && fmt.Sprint(r.Service.Port) == p.Published && d.dial(ctx, net.JoinHostPort(p.IP, p.Published))
				d.add("登録先と待受 "+service, ok, "FAIL", distributedGuide)
			}
		}
	}
	d.add("自ノード登録 "+names[service], found, "FAIL", "docker compose logs --tail 50 "+service)
}

func (d *checks) members(ctx context.Context) {
	raw, err := d.run(ctx, "docker", "compose", "exec", "-T", "consul-agent", "consul", "members")
	self, server := false, false
	for _, line := range strings.Split(raw, "\n") {
		f := strings.Fields(line)
		if len(f) < 4 || f[0] == "Node" {
			continue
		}
		alive := f[2] == "alive"
		if alive && f[0] == "agent-"+d.Values.Get("SINCRO_LOG_HOST") {
			self = true
		}
		if alive && f[3] == "server" {
			server = true
		}
		d.add("参加 "+f[0], alive, "FAIL", distributedGuide)
	}
	d.add("クラスター参加", err == nil && self && server, "FAIL", distributedGuide)
	if parent := d.Values["SINCRO_CONSUL_SERVER_HOST"]; parent != "" && parent != "sincro-consul-server" {
		for _, port := range []string{"8300", "8301"} {
			d.add("親 TCP "+port, d.dial(ctx, net.JoinHostPort(parent, port)), "FAIL", distributedGuide)
		}
	}
	synced, err := d.run(ctx, "timedatectl", "show", "--property=NTPSynchronized", "--value")
	d.add("時刻同期", err == nil && synced == "yes", "WARN", "timedatectl status")
}

func (d *checks) downstream(ctx context.Context, entries map[string][]registration) {
	wanted := []string{"SincroLogs"}
	if d.Values.Has("rtc") {
		rec := "SpeechRecognizer"
		if d.Values.Get("SINCRO_RECOGNIZER_LAYOUT") != "current" {
			rec += "CPU"
		}
		wanted = append(wanted, "SpeechExtractor", rec, "TextProcessor", "VoiceSynthesizer")
		if d.Values.Get("SINCRO_TRANSLATE_MODE") == "on" || len(entries["SpeechTranslator"]) > 0 {
			wanted = append(wanted, "SpeechTranslator")
		}
	}
	if render.NeedsS3(d.Values) {
		wanted = append(wanted, "SincroS3")
	}
	for _, name := range wanted {
		ok := false
		for _, r := range entries[name] {
			if r.passing() && r.Service.Address != "" && d.dial(ctx, net.JoinHostPort(r.Service.Address, fmt.Sprint(r.Service.Port))) {
				ok = true
				break
			}
		}
		d.add("接続 "+name, ok, "FAIL", "登録先・管理 LAN の許可ポートを確認。"+distributedGuide)
	}
}
