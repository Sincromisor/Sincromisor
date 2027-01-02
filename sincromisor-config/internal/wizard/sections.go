package wizard

import (
	"errors"
	"sincromisor/config/internal/model"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/schema"
	"strings"
)

// 各機能の短縮名は設定一覧に対応する。秘密値を質問や初期値に表示しない。
func (u *UI) field(m *model.Manifest, key string) {
	env := model.EnvKey(key)
	value := schema.Fields[env].Default
	if m.Preset != "standard" {
		if s, err := (render.Snapshot{}).Plan(*m, nil); err == nil {
			value = s.Values.Get(env)
		}
	}
	for _, group := range []schema.Values{m.Features, m.Cluster, m.Node.Access} {
		if v, ok := group[key]; ok {
			value = v
		}
	}
	assign(m, key, env, u.ask(key, value))
}

func (u *UI) setting(m *model.Manifest, s string) {
	k, v, ok := strings.Cut(s, "=")
	if !ok || k == "" {
		u.err = errors.New("設定は KEY=VALUE 形式です")
		return
	}
	if k == "node.name" {
		m.Node.Name = v
		return
	}
	if k == "node.manage_ip" {
		m.Node.IP = v
		return
	}
	if k == "node.capabilities" {
		m.Node.Capabilities = strings.Split(v, ",")
		return
	}
	if k == strings.ToLower(k) {
		k = model.EnvKey(k)
	}
	assign(m, strings.ToLower(strings.TrimPrefix(k, "SINCRO_")), k, v)
}

func (u *UI) section(m *model.Manifest, name string) {
	fields := func(keys string) {
		for _, k := range strings.Fields(keys) {
			u.field(m, k)
		}
	}
	switch name {
	case "llm":
		u.llm(m, true)
	case "speech":
		fields("recognizer_layout recognizer_precision recognizer_proper_noun_enable")
		if m.Features["recognizer_proper_noun_enable"] == "true" {
			fields("recognizer_proper_noun_dict_path")
		}
	case "synthesizer":
		fields("synthesizer_engine")
	case "access":
		u.access(m)
	case "auth":
		fields("auth_mode")
		if m.Features["auth_mode"] == "passkey" {
			fields("auth_rp_id auth_origins")
		}
	case "storage":
		fields("recognizer_storage synthesizer_cache_policy")
	case "logging":
		fields("log_conversation_enabled log_synthesis_enabled log_retention")
	case "capabilities":
		delete(m.Overrides, "COMPOSE_PROFILES")
		u.capabilities(m, strings.Join(m.Node.Capabilities, ","))
	case "advanced":
		for {
			line := u.ask("追加設定 KEY=VALUE (空行で終了)", "")
			if line == "" {
				break
			}
			u.setting(m, line)
		}
	default:
		u.err = errors.New("未対応の編集項目です")
	}
}
