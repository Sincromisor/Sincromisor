// Package detect は Linux ホストを読み取り専用で調査する。取得できない項目はゼロ値で返す。
package detect

import (
	"context"
	"encoding/csv"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Command は診断と対話で共有する、外部コマンドの実行境界。
type Command func(context.Context, string, ...string) (string, error)

// Run は応答しない Docker や GPU の問い合わせを打ち切る。標準エラーは転送しない。
func Run(ctx context.Context, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	data, err := exec.CommandContext(ctx, name, args...).Output()
	return strings.TrimSpace(string(data)), err
}

// GPU は推論精度の推奨とドライバー判定に使う。
type GPU struct {
	Name   string
	MiB    int
	BF16   bool
	Driver int
}

// GPUs は nvidia-smi の単位なし CSV を読み、解釈できない行を除く。
func GPUs(data string) []GPU {
	reader := csv.NewReader(strings.NewReader(data))
	reader.TrimLeadingSpace = true
	reader.FieldsPerRecord = -1
	rows, _ := reader.ReadAll()
	var out []GPU
	for _, row := range rows {
		if len(row) != 4 {
			continue
		}
		mem, e1 := strconv.Atoi(row[1])
		capability, e2 := strconv.ParseFloat(row[2], 64)
		driver, e3 := strconv.Atoi(strings.Split(row[3], ".")[0])
		if e1 == nil && e2 == nil && e3 == nil {
			out = append(out, GPU{row[0], mem, capability >= 8, driver})
		}
	}
	return out
}

// Host は NIC のアドレス、計算資源と実行環境の検出結果。
type Host struct {
	IPs             []netip.Prefix
	GPUs            []GPU
	Docker, Compose string
	Disk, Memory    uint64
}

// Inspect は任意の機器がなくても残りの情報を取得する。容量の単位はバイト。
func Inspect(ctx context.Context, run Command) Host {
	var h Host
	h.Docker, _ = run(ctx, "docker", "version", "--format", "{{.Server.Version}}")
	h.Compose, _ = run(ctx, "docker", "compose", "version", "--short")
	data, _ := run(ctx, "nvidia-smi", "--query-gpu=name,memory.total,compute_cap,driver_version", "--format=csv,noheader,nounits")
	h.GPUs = GPUs(data)
	var fs syscall.Statfs_t
	if syscall.Statfs(".", &fs) == nil {
		h.Disk = fs.Bavail * uint64(fs.Bsize)
	}
	info, _ := os.ReadFile("/proc/meminfo")
	if fields := strings.Fields(string(info)); len(fields) > 1 && fields[0] == "MemTotal:" {
		n, _ := strconv.ParseUint(fields[1], 10, 64)
		h.Memory = n * 1024
	}
	ifaces, _ := net.Interfaces()
	for _, nic := range ifaces {
		if nic.Flags&net.FlagUp == 0 || strings.HasPrefix(nic.Name, "br-") || strings.HasPrefix(nic.Name, "docker") {
			continue
		}
		addrs, _ := nic.Addrs()
		for _, addr := range addrs {
			if p, err := netip.ParsePrefix(addr.String()); err == nil && p.Addr().Is4() && p.Addr().IsGlobalUnicast() {
				h.IPs = append(h.IPs, p)
			}
		}
	}
	return h
}
