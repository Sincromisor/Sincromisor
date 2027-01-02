package schema

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestTemplates(t *testing.T) {
	seen := map[string]bool{}
	re := regexp.MustCompile(`(?m)^(?:# )?([A-Z0-9_]+)=(.*)$`)
	for _, f := range Files {
		path := filepath.Join("../../../examples/env", f)
		if f == ".env" {
			path = "../../../examples/compose.env"
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range re.FindAllStringSubmatch(string(data), -1) {
			k := m[1]
			field := Fields[k]
			if field.File != f || field.Kind == "" || !seen[k] && field.Default != strings.TrimSpace(m[2]) {
				t.Errorf("%s の配置または既定値が不一致", k)
			}
			if err := Check(k, field.Default); err != nil {
				t.Error(err)
			}
			seen[k] = true
		}
	}
	for k := range Fields {
		if !seen[k] {
			t.Errorf("%s が配布例にない", k)
		}
	}
}
