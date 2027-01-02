package doctor

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"sincromisor/config/internal/detect"
	"strings"
)

const guide = "documents/guides/requirements-details.md"

func compatible(version string) bool {
	var a, b, c int
	n, _ := fmt.Sscanf(strings.TrimPrefix(version, "v"), "%d.%d.%d", &a, &b, &c)
	return n == 3 && (a > 2 || a == 2 && (b > 24 || b == 24 && c >= 4))
}

func (d *checks) preflight(ctx context.Context, h detect.Host) {
	d.add("Docker Engine", h.Docker != "", "FAIL", "接続と権限を確認。docker version")
	d.add("Compose "+h.Compose, compatible(h.Compose), "FAIL", "v2.24.4 以上を導入。docker compose version")
	v := d.Values
	memory, disk := uint64(16), uint64(30)
	if v.Has("chat-lite") || v.Has("sincro-lite") {
		memory, disk = 2, 2
	}
	if v.Has("translate") {
		disk += 15
	}
	d.add(fmt.Sprintf("メモリの目安 %d GB", memory), h.Memory >= memory*1e9, "WARN", guide)
	d.add(fmt.Sprintf("空き容量の目安 %d GB", disk), h.Disk >= disk*1e9, "WARN", "保存先の空き容量を確認。df -h .")
	if v.Has("recognizer") && v.Get("SINCRO_RECOGNIZER_LAYOUT") == "current" || v.Has("translate") || v.Has("chat") && v.Get("SINCRO_LLM_ENGINE") == "llama" {
		d.gpu(ctx, h.GPUs)
	}
	st, err := os.Stat(filepath.Join(d.Dir, "secrets.env"))
	d.add("secrets.env", err == nil && st.Mode().Perm() == 0600, "WARN", "所有者だけに制限。設定ディレクトリで chmod 600 secrets.env")
	d.assets()
	raw, err := d.run(ctx, "docker", "compose", "config", "--format", "json")
	ok := err == nil && json.Unmarshal([]byte(raw), &d.project) == nil && len(d.project.Services) > 0
	d.add("起動対象", ok, "FAIL", "プロファイルを確認。docker compose config --services")
	if !ok {
		return
	}
	raw, err = d.run(ctx, "docker", "compose", "ps", "--all", "--format", "json")
	d.states = parsePS(raw)
	d.add("コンテナ一覧", err == nil, "FAIL", "docker compose ps -a")
	d.conflicts(ctx, h)
}

func (d *checks) gpu(ctx context.Context, gpus []detect.GPU) {
	d.add("GPU", len(gpus) > 0, "FAIL", "GPU を認識できません。nvidia-smi")
	for _, g := range gpus {
		d.add("ドライバー "+g.Name, g.Driver >= 580, "WARN", "580 系以降を推奨。"+guide)
		if d.Values.Has("recognizer") && d.Values.Get("SINCRO_RECOGNIZER_LAYOUT") == "current" {
			d.add("認識精度 "+g.Name, g.BF16 || d.Values.Get("SINCRO_RECOGNIZER_PRECISION") == "fp32", "FAIL", "BF16 非対応では SINCRO_RECOGNIZER_PRECISION=fp32 を指定。"+guide)
		}
	}
	runtimes, err := d.run(ctx, "docker", "info", "--format", "{{json .Runtimes}}")
	d.add("NVIDIA Container Toolkit", err == nil && strings.Contains(runtimes, "nvidia"), "FAIL", "Docker の GPU ランタイムを確認。"+guide)
}

func (d *checks) assets() {
	v := d.Values
	for key, active := range map[string]bool{"SINCRO_IRODORI_CACHE_DIR": v.Has("synthesizer") && v.Get("SINCRO_SYNTHESIZER_ENGINE") == "irodori", "SINCRO_TRANSLATOR_MODEL_DIR": v.Has("translate")} {
		if !active {
			continue
		}
		path := v.Get(key)
		if !filepath.IsAbs(path) {
			path = filepath.Join("compose", path)
		}
		entries, err := os.ReadDir(path)
		d.add(key, err == nil && len(entries) > 0, "FAIL", "モデルを事前配置。documents/design/infrastructure/storage.md")
	}
	for key, active := range map[string]bool{"SINCRO_RECOGNIZER_PROPER_NOUN_DICT_PATH": v.Has("recognizer") && v.Get("SINCRO_RECOGNIZER_PROPER_NOUN_ENABLE") == "true", "SINCRO_ANALYZER_PROPER_NOUN_DICTIONARY": v.Get("SINCRO_ANALYZER_PROPER_NOUN_DICTIONARY") != ""} {
		if !active {
			continue
		}
		path, ok := strings.CutPrefix(v.Get(key), "/opt/sincromisor/proper-noun-dictionaries/")
		st, err := os.Stat(filepath.Join("volumes/proper-noun-dictionaries", path))
		d.add(key, ok && filepath.IsLocal(path) && err == nil && st.Mode().IsRegular(), "FAIL", "CSV を配置。documents/guides/proper-noun-dictionary.md")
	}
}

// 自プロジェクトが既に使っているポートとネットワークは競合として扱わない。
func (d *checks) conflicts(ctx context.Context, h detect.Host) {
	for name, service := range d.project.Services {
		for _, p := range service.Ports {
			addr := net.JoinHostPort(p.IP, p.Published)
			if d.states[name].owns(p) {
				continue
			}
			var err error
			if p.Protocol == "udp" {
				var c net.PacketConn
				c, err = net.ListenPacket("udp", addr)
				if err == nil {
					c.Close()
				}
			} else {
				var l net.Listener
				l, err = net.Listen("tcp", addr)
				if err == nil {
					l.Close()
				}
			}
			d.add(name+" "+addr+"/"+p.Protocol, err == nil, "FAIL", "待受 IP と競合を確認。ss -lntu")
		}
	}
	subnet, err := netip.ParsePrefix(d.Values.Get("SINCRO_COMPOSE_NETWORK_SUBNET"))
	ok := err == nil
	for _, ip := range h.IPs {
		if subnet.Overlaps(ip) {
			ok = false
		}
	}
	list, e := d.run(ctx, "docker", "network", "ls", "--format", "{{.Name}}")
	for _, name := range strings.Fields(list) {
		if name == d.project.Name+"_sincromisor-net" {
			continue
		}
		subnets, err := d.run(ctx, "docker", "network", "inspect", "--format", "{{range .IPAM.Config}}{{.Subnet}} {{end}}", name)
		if err != nil {
			e = err
		}
		for _, text := range strings.Fields(subnets) {
			if ip, err := netip.ParsePrefix(text); err == nil && subnet.Overlaps(ip) {
				ok = false
			}
		}
	}
	d.add("Docker ネットワーク取得", e == nil, "WARN", "docker network ls")
	d.add("サブネット", ok, "FAIL", "SINCRO_COMPOSE_NETWORK_SUBNET を変更。"+guide)
}

type container struct {
	ID, Service, State, Health string
	ExitCode                   int
	Publishers                 []struct {
		URL, Protocol string
		PublishedPort int
	}
}

func (c container) owns(p port) bool {
	for _, pub := range c.Publishers {
		if c.State == "running" && pub.Protocol == p.Protocol && fmt.Sprint(pub.PublishedPort) == p.Published && (p.IP == "" || p.IP == pub.URL) {
			return true
		}
	}
	return false
}

// Compose の版により配列または一行一オブジェクトで返る。
func parsePS(raw string) map[string]container {
	var rows []container
	if json.Unmarshal([]byte(raw), &rows) != nil {
		decoder := json.NewDecoder(strings.NewReader(raw))
		for {
			var c container
			if decoder.Decode(&c) != nil {
				break
			}
			rows = append(rows, c)
		}
	}
	out := map[string]container{}
	for _, c := range rows {
		out[c.Service] = c
	}
	return out
}
