package wizard

import (
	"bufio"
	"io"
	"os"
	"path/filepath"
	"sincromisor/config/internal/detect"
	"sincromisor/config/internal/model"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/testenv"
	"strings"
	"testing"
)

func input(s string) *UI { return &UI{In: bufio.NewReader(strings.NewReader(s)), Out: io.Discard} }
func TestInitEdit(t *testing.T) {
	testenv.Project(t)
	u := input("\n\n\n")
	u.Host.GPUs = []detect.GPU{{Name: "gpu", BF16: false}}
	if err := u.Init(t.Context(), Options{Preset: "standard"}); err != nil {
		t.Fatal(err)
	}
	if err := input("chibi\nyes\n").Edit(t.Context(), Options{Section: "synthesizer"}); err != nil {
		t.Fatal(err)
	}
	s, _ := render.Read()
	if s.Values["SINCRO_RECOGNIZER_PRECISION"] != "fp32" || s.Values["SINCRO_SYNTHESIZER_ENGINE"] != "chibi" {
		t.Fatal("編集結果")
	}
	u.Yes = true
	if err := u.Init(t.Context(), Options{Preset: "sincro-lite"}); err == nil {
		t.Fatal("既存設定を上書き")
	}
}
func TestMigration(t *testing.T) {
	for _, preset := range []string{"compose", "chat-lite", "sincro-lite"} {
		t.Run(preset, func(t *testing.T) {
			testenv.Project(t)
			data, err := os.ReadFile(filepath.Join("examples", preset+".env"))
			if err != nil {
				t.Fatal(err)
			}
			data = append(data, []byte("\nCUSTOM=' x # $y '\nEMPTY=\nSINCRO_PROCESSOR_MASTRA_TOKEN=private\nSINCRO_ENV_DIR=custom\n")...)
			os.WriteFile(".env", data, 0600)
			os.Mkdir("custom", 0700)
			os.WriteFile("custom/secrets.env", []byte("OTHER=private\n"), 0600)
			os.WriteFile("custom/chat.env", []byte("SINCRO_AGENT_LLM_URL=https://example.test/v1\nSINCRO_AGENT_LLM_MODEL=sample\nCUSTOM=other\n"), 0600)
			if err = Import(); err != nil {
				t.Fatal(err)
			}
			if err = Import(); err == nil {
				t.Fatal("上書き")
			}
			got, _ := os.ReadFile(".env")
			yaml, _ := os.ReadFile(model.Path)
			if string(got) != string(data) || strings.Contains(string(yaml), "private") {
				t.Fatal("移行時の変更または秘密値混入")
			}
			s, _ := render.Read()
			m, err := model.Load()
			if err != nil {
				t.Fatal(err)
			}
			next, err := s.Plan(m, nil)
			if err != nil {
				t.Fatal(err)
			}
			if err = next.Save(nil); err != nil {
				t.Fatal(err)
			}
			after, err := render.Read()
			if err != nil {
				t.Fatal(err)
			}
			for k, v := range s.Values {
				if x, ok := after.Values[k]; !ok || x != v {
					t.Error(k)
				}
			}
			testenv.Compose(t)
		})
	}
}
func TestNonInteractive(t *testing.T) {
	testenv.Project(t)
	u := input("")
	u.Yes = true
	if err := u.Init(t.Context(), Options{Preset: "chat-lite", Settings: []string{"agent_llm_url=https://llm.test/v1", "agent_llm_model=small"}}); err != nil {
		t.Fatal(err)
	}
	if err := u.Edit(t.Context(), Options{Section: "logging", Settings: []string{"log_retention=3d"}}); err != nil {
		t.Fatal(err)
	}
	s, _ := render.Read()
	if s.Values["SINCRO_LOG_RETENTION"] != "3d" || s.Values["SINCRO_AGENT_LLM_MODEL"] != "small" {
		t.Fatal("設定を保持できません")
	}
}
func TestWorkerSwitch(t *testing.T) {
	testenv.Project(t)
	u := input("")
	u.Yes = true
	if err := u.Init(t.Context(), Options{Preset: "standard", Settings: []string{"chat_backend=worker", "processor_worker_url=https://example.test/v1"}}); err != nil {
		t.Fatal(err)
	}
	if err := input("llama\nyes\n").Edit(t.Context(), Options{Section: "llm"}); err != nil {
		t.Fatal(err)
	}
	s, _ := render.Read()
	if !s.Values.Has("chat") {
		t.Fatal("同梱推論が復帰しない")
	}
}

func TestImportDistributedFull(t *testing.T) {
	testenv.Project(t)
	os.WriteFile(".env", []byte("COMPOSE_FILE=compose.yml:compose/distributed.yml\nCOMPOSE_PROFILES=full,chat\nSINCRO_CONSUL_PUBLISH_HOST=192.0.2.1\nCUSTOM_PUBLIC_BIND_HOST=other\n"), 0600)
	if err := Import(); err != nil {
		t.Fatal(err)
	}
	m, err := model.Load()
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range []string{"chat", "rtc", "frontend", "backend", "logs", "s3"} {
		if !has(m, r) {
			t.Error(r)
		}
	}
	if m.Overrides["CUSTOM_PUBLIC_BIND_HOST"] != "other" {
		t.Fatal("独自設定が欠落")
	}
}
