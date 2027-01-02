package main

import (
	"bufio"
	"context"
	"flag"
	"os"
	"sincromisor/config/internal/detect"
	"sincromisor/config/internal/wizard"
	"strings"
)

func configure(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet(args[0], flag.ContinueOnError)
	var o wizard.Options
	u := wizard.UI{In: bufio.NewReader(os.Stdin), Out: os.Stdout}
	fs.BoolVar(&u.Yes, "yes", false, "質問を省略し適用")
	fs.StringVar(&o.Preset, "preset", "", "standard / chat-lite / sincro-lite / primary")
	fs.BoolVar(&o.Advanced, "advanced", false, "追加設定を入力")
	fs.Func("set", "設定 KEY=VALUE (秘密値を除く)", func(s string) error { o.Settings = append(o.Settings, s); return nil })
	tail := args[1:]
	if args[0] == "edit" && len(tail) > 0 && !strings.HasPrefix(tail[0], "-") {
		o.Section = tail[0]
		tail = tail[1:]
	}
	if err := fs.Parse(tail); err != nil {
		return err
	}
	u.Host = detect.Inspect(ctx, detect.Run)
	if args[0] == "edit" {
		return u.Edit(ctx, o)
	}
	return u.Init(ctx, o)
}
