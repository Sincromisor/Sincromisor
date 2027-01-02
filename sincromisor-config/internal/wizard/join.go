package wizard

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"os"
	"sincromisor/config/internal/model"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/schema"
	"sincromisor/config/internal/validate"
	"time"
)

// Export は配備済みの親の実効値を検査し、共有対象だけを参加情報に含める。
func Export(out io.Writer, path string, omit bool) error {
	m, err := model.Load()
	if err != nil {
		return err
	}
	if m.Mode != "primary" {
		return errors.New("join-info は親専用です")
	}
	s, err := render.Read()
	if err != nil {
		return err
	}
	expected, err := s.Plan(m, nil)
	if err != nil {
		return err
	}
	if err = s.Drift(expected); err != nil {
		return err
	}
	if err = validate.Static(s.Values); err != nil {
		return err
	}
	b := model.Bundle{Version: 1, Cluster: schema.Values{}}
	for _, k := range model.Shared {
		if k == "s3_host" {
			continue
		}
		b.Cluster[k] = s.Values.Get(model.EnvKey(k))
	}
	b.Cluster["consul_server_host"] = m.Node.IP
	if s.Values.Has("s3") {
		b.Cluster["s3_host"] = m.Node.IP
	} else if host := m.Cluster["s3_host"]; host != "" {
		b.Cluster["s3_host"] = host
	}
	if !omit {
		b.Secrets = schema.Values{}
		for _, k := range model.Keys {
			b.Secrets[k] = s.Values[k]
		}
	}
	token, err := b.Token()
	if err != nil {
		return err
	}
	if path != "" {
		return create(path, []byte(token+"\n"))
	}
	if !omit {
		fmt.Fprintln(os.Stderr, "共有鍵を含みます。履歴・ログに残さず、安全な経路で渡してください。")
	}
	_, err = fmt.Fprintln(out, token)
	return err
}

// JoinOptions は参加情報の入力方法と任意の疎通確認を指定する。
type JoinOptions struct {
	File                string
	Manual, Probe, Sync bool
	Settings            []string
}

func (u *UI) readBundle(o JoinOptions) (model.Bundle, error) {
	if o.Manual {
		b := model.Bundle{Version: 1, Cluster: schema.Values{}}
		for _, k := range model.Shared {
			def := schema.Fields[model.EnvKey(k)].Default
			if k == "consul_server_host" {
				def = ""
			}
			if x := u.ask(k, def); k != "s3_host" || x != "" {
				b.Cluster[k] = x
			}
		}
		return b, b.Check()
	}
	if o.File != "" && o.File != "-" {
		raw, err := os.ReadFile(o.File)
		if err != nil {
			return model.Bundle{}, err
		}
		return model.Decode(string(raw))
	}
	if o.File == "" && !u.Yes {
		fmt.Fprintln(u.Out, "参加情報を一行で貼り付けてください。")
	}
	line, err := u.In.ReadString('\n')
	if err != nil && len(line) == 0 {
		return model.Bundle{}, errors.New("参加情報がありません")
	}
	return model.Decode(line)
}

// Join は受信した共通部分だけを差し替える。同期ではホスト固有の質問や初期化を繰り返さない。
func (u *UI) Join(ctx context.Context, o JoinOptions) error {
	b, err := u.readBundle(o)
	if err != nil {
		return err
	}
	if o.Probe {
		dialer := net.Dialer{Timeout: 3 * time.Second}
		conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(b.Cluster["consul_server_host"], "8301"))
		if err != nil {
			return errors.New("親の TCP 8301 に接続できません。管理ネットワークを確認してください")
		}
		conn.Close()
	}
	m := model.New()
	if o.Sync {
		if len(o.Settings) > 0 {
			return errors.New("sync ではノード固有の設定を変更できません")
		}
		m, err = model.Load()
		if err != nil {
			return err
		}
		if m.Mode != "member" {
			return errors.New("sync は子専用です")
		}
		// 手書きのノード設定を同期の副作用で戻さない。
		old, err := render.Read()
		if err != nil {
			return err
		}
		expected, err := old.Plan(m, nil)
		if err != nil {
			return err
		}
		if err = old.Drift(expected); err != nil {
			return err
		}
		m.Cluster = b.Cluster
	} else {
		m.Mode = "member"
		m.Cluster = maps.Clone(b.Cluster)
		u.node(&m, "rtc")
		for _, s := range o.Settings {
			u.setting(&m, s)
		}
		if !maps.Equal(m.Cluster, b.Cluster) {
			return errors.New("共通設定は親で変更してください")
		}
		if has(m, "rtc") && !u.Yes {
			u.access(&m)
		}
		if has(m, "chat") && m.Cluster["llm_engine"] == "external" {
			u.llm(&m, false)
		}
		if has(m, "processor") {
			if m.Cluster["chat_backend"] == "worker" {
				u.field(&m, "processor_worker_url")
			} else if !has(m, "chat") {
				m.Overrides["SINCRO_PROCESSOR_MASTRA_URL"] = u.ask("AgentServer への管理経路 URL", m.Overrides["SINCRO_PROCESSOR_MASTRA_URL"])
				if !schema.HTTPURL(m.Overrides["SINCRO_PROCESSOR_MASTRA_URL"]) {
					return errors.New("SINCRO_PROCESSOR_MASTRA_URL が必要です")
				}
			}
		}
	}
	return u.save(ctx, m, b.Secrets, o.Sync)
}
