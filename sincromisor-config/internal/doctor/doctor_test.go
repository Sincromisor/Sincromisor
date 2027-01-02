package doctor

import (
	"bytes"
	"context"
	"encoding/json"
	"sincromisor/config/internal/detect"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/schema"
	"strings"
	"testing"
)

func TestPreflight(t *testing.T) {
	for _, v := range []string{"v2.24.3", "bad", "1.29.0"} {
		if compatible(v) {
			t.Fatal(v)
		}
	}
	calls := 0
	d := checks{Snapshot: render.Snapshot{Values: schema.Values{"COMPOSE_PROFILES": "chat-lite", "SINCRO_LLM_ENGINE": "external", "SINCRO_RECOGNIZER_LAYOUT": "cpu-all"}}, run: func(_ context.Context, cmd string, args ...string) (string, error) {
		if args[1] == "config" {
			return `{"services":{"service-initializer":{},"agent-server":{}}}`, nil
		}
		if args[1] == "ps" {
			return "{\"Service\":\"service-initializer\",\"State\":\"exited\",\"ExitCode\":0}\n{\"Service\":\"agent-server\",\"State\":\"running\",\"Health\":\"healthy\"}", nil
		}
		calls++
		return "", nil
	}}
	d.preflight(t.Context(), detect.Host{Docker: "28", Compose: "v2.24.4", Disk: 32 << 30, Memory: 16 << 30})
	d.containers()
	if calls != 1 || len(d.states) != 2 {
		t.Fatal(d.states)
	}
	for _, x := range d.Report {
		if x.Status == "FAIL" || strings.Contains(x.Check, "GPU") {
			t.Fatal(x)
		}
	}
}
func TestConsulAndJSON(t *testing.T) {
	d := checks{Snapshot: render.Snapshot{Values: schema.Values{"COMPOSE_PROFILES": "frontend", "SINCRO_LOG_HOST": "a", "SINCRO_CONSUL_SERVER_HOST": "192.0.2.1"}}, options: Options{Distributed: true}}
	json.Unmarshal([]byte(`{"services":{"sincro-frontend":{}}}`), &d.project)
	d.dial = func(context.Context, string) bool { return true }
	d.run = func(_ context.Context, _ string, args ...string) (string, error) {
		switch args[0] {
		case "inspect":
			return "172.28.0.4", nil
		case "show":
			return "yes", nil
		}
		switch args[len(args)-1] {
		case "members":
			return "agent-a 192.0.2.2:8311 alive client\nparent 192.0.2.1:8301 alive server", nil
		case "http://127.0.0.1:8500/v1/catalog/services":
			return `{"SincroFrontend":[]}`, nil
		default:
			return `[{"Node":{"Node":"agent-a"},"Service":{"Address":"172.28.0.3"},"Checks":[{"Status":"critical","Output":"private"}]}]`, nil
		}
	}
	d.consul(t.Context())
	var out bytes.Buffer
	bad, err := d.Report.Print(&out, true)
	if !bad || err != nil || strings.Contains(out.String(), "private") {
		t.Fatal(out.String())
	}
	var rows []map[string]string
	if json.Unmarshal(out.Bytes(), &rows) != nil {
		t.Fatal(out.String())
	}
	failures := map[string]bool{}
	for _, row := range rows {
		if row["check"] == "" || row["status"] == "" {
			t.Fatal(row)
		}
		if row["status"] == "FAIL" {
			if row["action"] == "" {
				t.Fatal(row)
			}
			failures[row["check"]] = true
		}
	}
	if !failures["登録 IP sincro-frontend"] || !failures["SincroFrontend agent-a"] || failures["クラスター参加"] {
		t.Fatal(failures)
	}
}
