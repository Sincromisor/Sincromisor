package wizard

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"sincromisor/config/internal/detect"
	"sincromisor/config/internal/model"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/schema"
	"sincromisor/config/internal/validate"
	"strconv"
	"strings"
)

// UI はトークンと後続の回答を同じ入力バッファから順に読む。
type UI struct {
	In   *bufio.Reader
	Out  io.Writer
	Host detect.Host
	Yes  bool
	err  error
}

// Options は質問を省略する初期値と編集対象をまとめる。
type Options struct {
	Preset, Section string
	Advanced        bool
	Settings        []string
}

func (u *UI) ask(label, def string) string {
	if u.Yes || u.err != nil {
		return def
	}
	fmt.Fprintf(u.Out, "%s [%s] ", label, def)
	line, err := u.In.ReadString('\n')
	if err != nil && len(line) == 0 {
		u.err = errors.New("入力が中断されました")
		return def
	}
	if x := strings.TrimSpace(line); x != "" {
		return x
	}
	return def
}

func (u *UI) number(label, def string) string {
	x := u.ask(label, def)
	if _, err := strconv.Atoi(x); err != nil {
		u.err = errors.New("数値を指定してください")
	}
	return x
}

func (u *UI) node(m *model.Manifest, roles string) {
	name, _ := os.Hostname()
	m.Node.Name = u.ask("ノード名", name)
	var ips []string
	for _, p := range u.Host.IPs {
		ips = append(ips, p.Addr().String())
	}
	ip := ""
	if len(ips) > 0 {
		ip = ips[0]
	}
	m.Node.IP = u.ask("管理 IPv4 候補 "+strings.Join(ips, ", "), ip)
	u.capabilities(m, roles)
}

func (u *UI) capabilities(m *model.Manifest, def string) {
	v := u.ask("担当機能をカンマ区切りで指定 "+strings.Join(model.Roles, " "), def)
	m.Node.Capabilities = nil
	for _, s := range strings.Split(v, ",") {
		if s = strings.TrimSpace(s); s != "" {
			m.Node.Capabilities = append(m.Node.Capabilities, s)
		}
	}
}

func (u *UI) access(m *model.Manifest) {
	a := m.Node.Access
	def := "local"
	if a["pion_public_ipv4"] != "" && a["pion_public_ipv4"] != "127.0.0.1" {
		def = "lan"
	}
	switch u.ask("アクセス範囲 local / lan", def) {
	case "local":
		m.Node.Access = schema.Values{}
	case "lan":
		ip := a["pion_public_ipv4"]
		if ip == "" || ip == "127.0.0.1" {
			ip = m.Node.IP
			if ip == "" && len(u.Host.IPs) > 0 {
				ip = u.Host.IPs[0].Addr().String()
			}
		}
		a["pion_public_ipv4"] = u.ask("ブラウザーから届く IPv4", ip)
		a["pion_media_bind_host"] = u.ask("メディア待受 IPv4", fallback(a["pion_media_bind_host"], a["pion_public_ipv4"]))
		a["pion_media_udp_port"] = u.number("UDP ポート", fallback(a["pion_media_udp_port"], "3479"))
		a["management"] = u.ask("HTTPS 終端用のループバック公開 true / false", fallback(a["management"], "true"))
	default:
		u.err = errors.New("アクセス範囲が不正です")
	}
}
func fallback(x, def string) string {
	if x != "" {
		return x
	}
	return def
}

func (u *UI) llm(m *model.Manifest, choose bool) {
	if choose {
		old := m.Cluster["llm_engine"]
		def := fallback(m.Cluster["llm_engine"], "llama")
		switch x := u.ask("会話 AI llama / external / worker", def); x {
		case "worker":
			m.Cluster["chat_backend"] = "worker"
			u.field(m, "processor_worker_url")
			return
		case "llama", "external":
			m.Cluster["llm_engine"] = x
			if x == "llama" && old == "external" {
				delete(m.Features, "agent_llm_url")
				delete(m.Features, "agent_llm_model")
				delete(m.Features, "llama_model_file")
			}
			if m.Cluster["chat_backend"] == "worker" {
				m.Cluster["chat_backend"] = "specialist"
			}
		default:
			u.err = errors.New("会話 AI の選択が不正です")
			return
		}
	}
	if m.Cluster["llm_engine"] == "external" {
		m.Features["agent_llm_url"] = u.ask("外部 API の URL", m.Features["agent_llm_url"])
		m.Features["agent_llm_model"] = u.ask("API のモデル名", m.Features["agent_llm_model"])
		fmt.Fprintln(u.Out, "必要な API キーは env/secrets.env に設定してください。")
	}
}

func (u *UI) precision(m *model.Manifest) {
	rec := "bf16"
	if len(u.Host.GPUs) > 0 {
		g := u.Host.GPUs[0]
		fmt.Fprintf(u.Out, "%s %d MiB\n", g.Name, g.MiB)
		if !g.BF16 {
			rec = "fp32"
		} else if g.MiB <= 12*1024 {
			rec = "int8"
		}
	} else {
		fmt.Fprintln(u.Out, "GPU を検出できません。CPU 専用なら軽量構成を選択してください。")
	}
	m.Features["recognizer_precision"] = u.ask("認識精度 bf16 / int8 / fp32", rec)
}

// Init は既存の構成を検出した場合は移行を案内し、暗黙に上書きしない。
func (u *UI) Init(ctx context.Context, o Options) error {
	m := model.New()
	p := o.Preset
	if p == "" {
		p = u.ask("構成 standard / chat-lite / sincro-lite / primary", "standard")
	}
	if p == "primary" {
		m.Mode = p
		u.node(&m, "logs,s3,chat,processor")
	} else {
		m.Preset = p
	}
	if m.Mode == "standalone" || has(m, "rtc") {
		u.access(&m)
	}
	if p == "chat-lite" {
		m.Cluster["llm_engine"] = "external"
		u.llm(&m, false)
	}
	if m.Preset == "standard" {
		if m.Mode == "standalone" || has(m, "chat") {
			u.llm(&m, true)
		}
		if m.Mode == "standalone" || has(m, "recognizer") {
			u.precision(&m)
		}
	}
	if o.Advanced {
		u.section(&m, "advanced")
	}
	return u.finish(ctx, m, o, false)
}

func has(m model.Manifest, role string) bool {
	return schema.Values{"COMPOSE_PROFILES": strings.Join(m.Node.Capabilities, ",")}.Has(role)
}

// Edit は選択した設定だけを変更し、差分を提示してから保存する。
func (u *UI) Edit(ctx context.Context, o Options) error {
	m, err := model.Load()
	if err != nil {
		return err
	}
	if o.Section == "" {
		o.Section = u.ask("編集する機能 llm / speech / synthesizer / access / auth / storage / logging / capabilities / advanced", "llm")
	}
	if !u.Yes || len(o.Settings) == 0 {
		u.section(&m, o.Section)
	}
	return u.finish(ctx, m, o, true)
}

func (u *UI) finish(ctx context.Context, m model.Manifest, o Options, edit bool) error {
	for _, s := range o.Settings {
		u.setting(&m, s)
	}
	if m.Mode == "standalone" && m.Preset == "standard" && m.Cluster["chat_backend"] == "worker" && len(m.Node.Capabilities) == 0 {
		m.Overrides["COMPOSE_PROFILES"] = "full"
	} else if o.Section == "llm" && m.Overrides["COMPOSE_PROFILES"] == "full" && m.Cluster["chat_backend"] != "worker" {
		delete(m.Overrides, "COMPOSE_PROFILES")
	}
	return u.save(ctx, m, nil, edit)
}

func (u *UI) save(ctx context.Context, m model.Manifest, keys schema.Values, edit bool) error {
	if u.err != nil {
		return u.err
	}
	if !edit {
		if _, err := os.Lstat(model.Path); !errors.Is(err, os.ErrNotExist) {
			return errors.New("既存設定には edit または sync を使用してください")
		}
	}
	s, err := render.Read()
	if err != nil {
		return err
	}
	if !edit {
		for f, v := range s.Files {
			if f == ".env" || f != "secrets.env" && len(v) > 0 {
				return errors.New("既存設定には import を使用してください")
			}
		}
	}
	data, err := m.Encode()
	if err != nil {
		return err
	}
	next, err := s.Plan(m, keys)
	if err != nil {
		return err
	}
	if err = validate.BeforeWrite(ctx, next); err != nil {
		return err
	}
	s.Diff(u.Out, next)
	if edit && !u.Yes && u.ask("変更を保存しますか (yes/no)", "no") != "yes" {
		return errors.New("変更しませんでした")
	}
	return next.Save(data)
}
