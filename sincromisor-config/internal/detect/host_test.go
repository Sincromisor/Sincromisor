package detect

import (
	"context"
	"os"
	"testing"
)

func TestHost(t *testing.T) {
	g := GPUs("older, 4096, 7.5, 580.1\nnew, 12288, 8.6, 581.0\ninvalid")
	if len(g) != 2 || g[0].BF16 || !g[1].BF16 || g[1].MiB != 12288 || g[1].Driver != 581 {
		t.Fatal(g)
	}
	if h := Inspect(t.Context(), func(context.Context, string, ...string) (string, error) { return "", os.ErrNotExist }); len(h.GPUs) > 0 || h.Docker != "" {
		t.Fatal("検出失敗時の代替")
	}
}
