// Package testenv は配備済みの設定に触れずに実際の Compose 定義を検査する。
package testenv

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Project は各パッケージのテストから一時的なプロジェクトへ移動する。
func Project(t *testing.T) {
	t.Helper()
	root, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	for _, name := range []string{"compose.yml", "compose", "Docker", "examples"} {
		if err := os.Symlink(filepath.Join(root, name), filepath.Join(dir, name)); err != nil {
			t.Fatal(err)
		}
	}
	t.Chdir(dir)
}

// Compose は親プロセスの配備設定を引き継がずに構成を解決する。
func Compose(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("docker"); err != nil {
		t.Skip("Docker CLI がありません")
	}
	cmd := exec.Command("docker", "compose", "config", "--quiet")
	for _, s := range os.Environ() {
		if !strings.HasPrefix(s, "SINCRO_") && !strings.HasPrefix(s, "COMPOSE_") {
			cmd.Env = append(cmd.Env, s)
		}
	}
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
}
