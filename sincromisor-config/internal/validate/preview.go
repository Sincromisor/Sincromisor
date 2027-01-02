package validate

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"sincromisor/config/internal/render"
	"time"
)

// BeforeWrite は配備先の既存設定に触れず、新しい設定で Compose を解決する。
// Docker CLI がない生成専用ホストでは静的検証まで行い、配備時に validate で確認する。
func BeforeWrite(ctx context.Context, next render.Snapshot) error {
	if err := Static(next.Values); err != nil {
		return err
	}
	for _, name := range filepath.SplitList(next.Values.Get("COMPOSE_FILE")) {
		if name == "compose.yml" || filepath.Dir(name) == "compose" && filepath.IsLocal(name) {
			continue
		}
		return errors.New("COMPOSE_FILE の追加ファイルは compose/ 内に指定してください")
	}
	if _, err := exec.LookPath("docker"); err != nil {
		return nil
	}
	if _, err := os.Stat("compose.yml"); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	tmp, err := os.MkdirTemp("", "sincromisor-preview-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	for _, name := range []string{"compose.yml", "compose", "Docker"} {
		src, err := filepath.Abs(name)
		if err != nil {
			return err
		}
		if err = os.Symlink(src, filepath.Join(tmp, name)); err != nil {
			return err
		}
	}
	if err = next.Stage(tmp); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "docker", "compose", "config", "--quiet")
	cmd.Dir = tmp
	if cmd.Run() != nil {
		return errors.New("生成予定の Compose 構成を解決できません。プロファイルと追加ファイルを確認してください")
	}
	return nil
}
