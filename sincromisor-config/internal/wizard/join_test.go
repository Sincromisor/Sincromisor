package wizard

import (
	"bytes"
	"os"
	"reflect"
	"sincromisor/config/internal/model"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/schema"
	"sincromisor/config/internal/testenv"
	"strings"
	"testing"
)

func TestJoinAndSync(t *testing.T) {
	var token, update, public string
	t.Run("parent", func(t *testing.T) {
		testenv.Project(t)
		u := input("")
		u.Yes = true
		o := Options{Preset: "primary", Settings: []string{"node.manage_ip=192.0.2.1", "node.name=parent", "node.capabilities=logs,s3,chat", "recognizer_layout=cpu-all"}}
		if err := u.Init(t.Context(), o); err != nil {
			t.Fatal(err)
		}
		testenv.Compose(t)
		var out bytes.Buffer
		if err := Export(&out, "cluster.join", false); err != nil {
			t.Fatal(err)
		}
		st, err := os.Stat("cluster.join")
		if err != nil || st.Mode().Perm() != 0600 {
			t.Fatal("参加情報の権限")
		}
		data, _ := os.ReadFile("cluster.join")
		token = string(data)
		if err := u.Edit(t.Context(), Options{Section: "storage", Settings: []string{"synthesizer_cache_policy=short"}}); err != nil {
			t.Fatal(err)
		}
		if err := Export(&out, "", true); err != nil {
			t.Fatal(err)
		}
		public = out.String()
		b, err := model.Decode(public)
		if err != nil || b.Secrets != nil {
			t.Fatal("鍵の除外")
		}
		out.Reset()
		if err := Export(&out, "", false); err != nil {
			t.Fatal(err)
		}
		b, err = model.Decode(out.String())
		if err != nil {
			t.Fatal(err)
		}
		b.Secrets["SINCRO_AGENT_ADMIN_TOKEN"] = "replacement"
		update, err = b.Token()
		if err != nil {
			t.Fatal(err)
		}
	})
	for _, role := range []string{"rtc", "recognizer", "synthesizer", "translate", "extractor,analyzer"} {
		t.Run(role, func(t *testing.T) {
			testenv.Project(t)
			u := input(token + "child\n192.0.2.2\n" + role + "\nlan\n\n\n\n\n")
			if err := u.Join(t.Context(), JoinOptions{}); err != nil {
				t.Fatal(err)
			}
			testenv.Compose(t)
			m, err := model.Load()
			if err != nil {
				t.Fatal(err)
			}
			s, _ := render.Read()
			if role == "recognizer" && s.Values["SINCRO_CPU_RECOGNIZER_PUBLIC_BIND_PORT"] != "8006" {
				t.Fatal("CPU 登録ポート")
			}
			if render.NeedsS3(s.Values) && !strings.Contains(s.Values["COMPOSE_FILE"], "distributed-remote-s3") {
				t.Fatal("別ホスト S3")
			}
			for _, data := range []string{public, update} {
				os.WriteFile("input.join", []byte(data), 0600)
				u.Yes = true
				if err := u.Join(t.Context(), JoinOptions{Sync: true, File: "input.join"}); err != nil {
					t.Fatal(err)
				}
				after, err := model.Load()
				if err != nil || !reflect.DeepEqual(m.Node, after.Node) {
					t.Fatal("ノード固有設定が変更された")
				}
				got, err := render.Read()
				if err != nil {
					t.Fatal(err)
				}
				key := s.Values["SINCRO_AGENT_ADMIN_TOKEN"]
				if data == update {
					key = "replacement"
				}
				if got.Values["SINCRO_AGENT_ADMIN_TOKEN"] != key {
					t.Fatal("鍵の引継ぎ")
				}
				bundle, _ := model.Decode(data)
				for k, v := range bundle.Cluster {
					if k != "s3_host" && got.Values.Get(model.EnvKey(k)) != v {
						t.Fatal(k)
					}
				}
				testenv.Compose(t)
			}
		})
	}
}
func TestRejectBundle(t *testing.T) {
	b := model.Bundle{Version: 1, Cluster: schema.Values{"consul_server_host": "192.0.2.3", "manage_ip": "192.0.2.8"}}
	if _, err := b.Token(); err == nil {
		t.Fatal("ノード項目を受理")
	}
	if _, err := model.Decode("invalid"); err == nil {
		t.Fatal("不正な入力を受理")
	}
}

func TestManual(t *testing.T) {
	testenv.Project(t)
	answers := "192.0.2.1\n" + strings.Repeat("\n", len(model.Shared)-1) + "translator\n192.0.2.5\ntranslate\n"
	if err := input(answers).Join(t.Context(), JoinOptions{Manual: true}); err != nil {
		t.Fatal(err)
	}
	s, _ := render.Read()
	if s.Values["SINCRO_CONSUL_SERVER_HOST"] != "192.0.2.1" || s.Values["SINCRO_TRANSLATOR_PUBLIC_BIND_HOST"] != "192.0.2.5" {
		t.Fatal("手動参加")
	}
}

func TestSyncGuards(t *testing.T) {
	testenv.Project(t)
	os.Mkdir("env", 0700)
	os.WriteFile("env/secrets.env", []byte("SINCRO_S3_SECRET_KEY=fixture\n"), 0600)
	b := model.Bundle{Version: 1, Cluster: schema.Values{}}
	for _, k := range model.Shared {
		if k != "s3_host" {
			b.Cluster[k] = schema.Fields[model.EnvKey(k)].Default
		}
	}
	b.Cluster["consul_server_host"] = "192.0.2.1"
	token, err := b.Token()
	if err != nil {
		t.Fatal(err)
	}
	if err := input(token+"\nnode\n192.0.2.2\nrecognizer\n").Join(t.Context(), JoinOptions{}); err == nil {
		t.Fatal("共有アクセスキー不足を許容")
	}
	os.WriteFile("env/secrets.env", []byte("SINCRO_S3_SECRET_KEY=fixture\nSINCRO_S3_ACCESS_KEY=test\n"), 0600)
	if err := input(token+"\nnode\n192.0.2.2\nrecognizer\n").Join(t.Context(), JoinOptions{}); err != nil {
		t.Fatal(err)
	}
	original, _ := os.ReadFile(".env")
	changed := append(original, []byte("LOCAL=preserve\n")...)
	os.WriteFile(".env", changed, 0600)
	u := input(token)
	u.Yes = true
	if err := u.Join(t.Context(), JoinOptions{Sync: true}); err == nil {
		t.Fatal("差異を無視")
	}
	if data, _ := os.ReadFile(".env"); !bytes.Equal(data, changed) {
		t.Fatal("既存設定が消失")
	}
}
