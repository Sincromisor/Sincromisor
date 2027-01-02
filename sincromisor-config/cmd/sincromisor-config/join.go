package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"os"
	"sincromisor/config/internal/detect"
	"sincromisor/config/internal/wizard"
)

func participate(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet(args[0], flag.ContinueOnError)
	if args[0] == "join-info" {
		out := fs.String("out", "", "参加情報を新規ファイルに保存")
		omit := fs.Bool("without-secrets", false, "共有鍵を含めない")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() != 0 {
			return errors.New("出力先には --out を使用してください")
		}
		return wizard.Export(os.Stdout, *out, *omit)
	}
	o := wizard.JoinOptions{Sync: args[0] == "sync"}
	u := wizard.UI{In: bufio.NewReader(os.Stdin), Out: os.Stdout}
	fs.StringVar(&o.File, "in", "", "参加情報ファイル。- は標準入力")
	fs.BoolVar(&o.Manual, "manual", false, "共通設定を手入力")
	fs.BoolVar(&o.Probe, "check", false, "親の TCP 8301 に接続確認")
	fs.BoolVar(&u.Yes, "yes", false, "質問を省略して適用")
	fs.Func("set", "子の設定 KEY=VALUE", func(s string) error { o.Settings = append(o.Settings, s); return nil })
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	if fs.NArg() != 0 || o.Manual && (o.File != "" || u.Yes) {
		return errors.New("参加情報は --in、標準入力、または --manual で指定してください")
	}
	if !o.Sync {
		u.Host = detect.Inspect(ctx, detect.Run)
	}
	return u.Join(ctx, o)
}
