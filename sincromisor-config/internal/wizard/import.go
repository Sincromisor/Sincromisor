// Package wizard は対話と既存設定の移行を同じマニフェスト・検証処理に接続する。
package wizard

import (
	"errors"
	"os"
	"sincromisor/config/internal/model"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/schema"
	"slices"
	"strings"
)

// Import は既存の .env を優先して読み、移行先がなければマニフェストだけを新規作成する。
// 旧形式の秘密値は明示的な render 時に元ファイルから移す。
func Import() error {
	s, err := render.Read()
	if err != nil {
		return err
	}
	if s.Files[".env"] == nil {
		return errors.New(".env がありません")
	}
	m := fromEnv(s)
	// 分散の自動展開で表現できない既存設定は移行後の暗黙の切替を防ぐ。
	if m.Mode != "standalone" {
		plan, err := s.Plan(m, nil)
		if err != nil {
			return err
		}
		for k, x := range s.Values {
			if k == "COMPOSE_PROFILES" || k == "COMPOSE_FILE" {
				continue
			}
			if plan.Values.Get(k) != x {
				return errors.New("分散構成の自動展開と既存設定が一致しません。管理 IP、登録先、共有鍵を確認してください")
			}
		}
		for _, f := range strings.Split(s.Values.Get("COMPOSE_FILE"), ":") {
			if !slices.Contains(strings.Split(plan.Values["COMPOSE_FILE"], ":"), f) {
				return errors.New("追加の Compose ファイルを保持できないため移行しませんでした")
			}
		}
	}
	data, err := m.Encode()
	if err != nil {
		return err
	}
	return create(model.Path, data)
}

func create(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		os.Remove(path)
		return errors.New("ファイルの保存に失敗しました")
	}
	return nil
}

func fromEnv(s render.Snapshot) model.Manifest {
	m := model.New()
	v := s.Values
	profiles, files := v.Get("COMPOSE_PROFILES"), v.Get("COMPOSE_FILE")
	switch profiles {
	case "chat-lite", "sincro-lite":
		m.Preset = profiles
	case "full,chat":
	default:
		for _, p := range strings.Split(profiles, ",") {
			if slices.Contains(model.Roles, p) {
				m.Node.Capabilities = append(m.Node.Capabilities, p)
			} else if p != "primary" {
				m.Overrides["COMPOSE_PROFILES"] = profiles
				m.Node.Capabilities = nil
				break
			}
		}
	}
	if strings.Contains(files, "compose/distributed.yml") {
		if v.Has("full") {
			delete(m.Overrides, "COMPOSE_PROFILES")
			m.Node.Capabilities = []string{"backend", "rtc", "frontend", "logs"}
			for _, role := range strings.Split(profiles, ",") {
				if role != "full" && role != "primary" && !slices.Contains(m.Node.Capabilities, role) {
					m.Node.Capabilities = append(m.Node.Capabilities, role)
				}
			}
		}
		m.Mode = "primary"
		if strings.Contains(files, "distributed-member") || v.Get("SINCRO_CONSUL_SERVER_HOST") != "sincro-consul-server" {
			m.Mode = "member"
		}
		m.Node.Name = v.Get("SINCRO_LOG_HOST")
		m.Node.IP = v["SINCRO_CONSUL_PUBLISH_HOST"]
		if !strings.Contains(files, "distributed-remote-s3") && render.NeedsS3(v) && !v.Has("s3") {
			m.Node.Capabilities = append(m.Node.Capabilities, "s3")
		}
	}
	if strings.Contains(files, "compose/management.yml") {
		m.Node.Access["management"] = "true"
	}
	secrets := s.Secrets()
	for k, x := range v {
		if _, ok := secrets[k]; ok || k == "COMPOSE_FILE" || k == "COMPOSE_PROFILES" {
			continue
		}
		key := strings.ToLower(strings.TrimPrefix(k, "SINCRO_"))
		if _, known := schema.Fields[k]; known && m.Mode != "standalone" && derived(k) {
			continue
		}
		if _, known := schema.Fields[k]; known {
			assign(&m, key, k, x)
		} else {
			m.Overrides[k] = x
		}
	}
	if m.Mode == "standalone" {
		expected := "compose.yml"
		if m.Preset != "standard" {
			expected += ":compose/" + m.Preset + ".yml"
		}
		if m.Node.Access["management"] == "true" {
			expected += ":compose/management.yml"
		}
		if expected != files {
			delete(m.Node.Access, "management")
			m.Overrides["COMPOSE_FILE"] = files
		}
	}
	return m
}

func derived(k string) bool {
	return k == "SINCRO_LOG_HOST" || k == "SINCRO_CONSUL_ADVERTISE_ADDR" || k == "SINCRO_CONSUL_PUBLISH_HOST" || strings.Contains(k, "_PUBLIC_BIND_") || k == "SINCRO_PION_SERVICE_BIND_HOST"
}

// assign は共通設定が編集後も参加情報へ反映されるよう格納先を統一する。
func assign(m *model.Manifest, key, env, value string) {
	_, known := schema.Fields[env]
	switch {
	case slices.Contains(model.Shared, key):
		m.Cluster[key] = value
	case slices.Contains(strings.Fields("pion_public_ipv4 pion_media_bind_host pion_media_udp_port frontend_bind_host management"), key):
		m.Node.Access[key] = value
	case known:
		m.Features[key] = value
	default:
		m.Overrides[env] = value
	}
}
