package validate

import (
	"bytes"
	"os"
	"sincromisor/config/internal/model"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/schema"
	"sincromisor/config/internal/testenv"
	"testing"
)

func TestReject(t *testing.T) {
	for _, v := range []schema.Values{
		{"SINCRO_AGENT_LLM_MODEL": "other"},
		{"SINCRO_LLM_ENGINE": "external"},
		{"SINCRO_CHAT_BACKEND": "worker"},
		{"SINCRO_LLAMA_FLASH_ATTN": "off"},
		{"SINCRO_LLAMA_FLASH_ATTN": "off", "SINCRO_LLAMA_CACHE_TYPE_V": "iq4_nl"}, {"SINCRO_LLAMA_CACHE_TYPE_K": "bad"},
		{"SINCRO_AUTH_MODE": "passkey", "SINCRO_AUTH_RP_ID": "site.test", "SINCRO_AUTH_ORIGINS": "https://other.test"},
		{"SINCRO_PION_PUBLIC_IPV4": "192.0.2.8"},
		{"COMPOSE_FILE": "compose.yml:compose/distributed.yml"},
	} {
		if Static(v) == nil {
			t.Errorf("不正な設定を受理 %v", v)
		}
	}
}
func TestGenerated(t *testing.T) {
	for _, name := range []string{"standard", "chat-lite", "sincro-lite", "primary", "rtc", "recognizer", "synthesizer"} {
		t.Run(name, func(t *testing.T) {
			testenv.Project(t)
			m := model.New()
			switch name {
			case "standard", "chat-lite", "sincro-lite":
				m.Preset = name
				if name == "chat-lite" {
					m.Features["agent_llm_url"] = "https://llm.test/v1"
					m.Features["agent_llm_model"] = "small"
				}
			case "primary":
				m.Mode = name
				m.Node = model.Node{Name: "main", IP: "192.0.2.1", Capabilities: []string{"logs", "s3", "chat"}}
			default:
				m.Mode = "member"
				m.Node = model.Node{Name: "child", IP: "192.0.2.2", Capabilities: []string{name}}
				m.Cluster["consul_server_host"] = "192.0.2.1"
			}
			data, err := m.Encode()
			if err != nil {
				t.Fatal(err)
			}
			s, err := render.Read()
			if err != nil {
				t.Fatal(err)
			}
			secret := "fixture $x #a' \" !"
			keys := schema.Values{"SINCRO_AGENT_ADMIN_TOKEN": secret, "SINCRO_S3_ACCESS_KEY": "fixture-access", "SINCRO_S3_SECRET_KEY": "fixture-secret"}
			if name == "primary" {
				keys = nil
			}
			next, err := s.Plan(m, keys)
			if err != nil {
				t.Fatal(err)
			}
			if err = Static(next.Values); err != nil {
				t.Fatal(err)
			}
			if err = BeforeWrite(t.Context(), next); err != nil {
				t.Fatal(err)
			}
			var buf bytes.Buffer
			s.Diff(&buf, next)
			if bytes.Contains(buf.Bytes(), []byte("fixture")) {
				t.Fatal("秘密情報が差分へ混入")
			}
			if err = next.Save(data); err != nil {
				t.Fatal(err)
			}
			if st, err := os.Stat("env/secrets.env"); err != nil || st.Mode().Perm() != 0600 {
				t.Fatal("権限")
			}
			actual, err := render.Read()
			if err != nil {
				t.Fatal(err)
			}
			if err = actual.Drift(next); err != nil {
				t.Fatal(err)
			}
			loaded, err := model.Load()
			if err != nil {
				t.Fatal(err)
			}
			again, err := actual.Plan(loaded, nil)
			if err != nil || actual.Drift(again) != nil {
				t.Fatal("再生成で差異", err)
			}
			testenv.Compose(t)
			actual.Files[".env"]["EXTRA"] = "x"
			if actual.Drift(again) == nil {
				t.Fatal("差異を見落とした")
			}
		})
	}
}

func TestOwnership(t *testing.T) {
	m := model.New()
	m.Features["agent_memory_prompt_token_budget"] = "128"
	if _, err := (render.Snapshot{}).Plan(m, nil); err != nil {
		t.Fatal(err)
	}
	m.Mode = "member"
	m.Node = model.Node{IP: "192.0.2.2", Name: "child", Capabilities: []string{"rtc"}}
	m.Overrides["COMPOSE_FILE"] = "compose.yml"
	if _, err := (render.Snapshot{}).Plan(m, nil); err == nil {
		t.Fatal("子の追加ファイルを変更できた")
	}
}
