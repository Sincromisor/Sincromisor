// 設定ツールはカレントディレクトリを配備先とする。コンテナの起動や停止は行わない。
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"sincromisor/config/internal/model"
	"sincromisor/config/internal/render"
	"sincromisor/config/internal/validate"
	"sincromisor/config/internal/wizard"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	err := run(ctx, os.Args[1:])
	stop()
	if err != nil && !errors.Is(err, flag.ErrHelp) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run(ctx context.Context, args []string) error {
	if len(args) == 0 || args[0] == "--help" || args[0] == "help" {
		fmt.Println("sincromisor-config render [--diff | --dry-run] | validate | doctor | init | edit [section] | import | join-info | join | sync")
		return nil
	}
	switch args[0] {
	case "join-info", "join", "sync":
		return participate(ctx, args)
	case "init", "edit":
		return configure(ctx, args)
	case "import":
		return wizard.Import()
	case "doctor":
		return diagnose(ctx, args[1:])
	case "render":
		return generate(ctx, args[1:])
	case "validate":
		s, err := render.Read()
		if err != nil {
			return err
		}
		if err = validate.Current(ctx, s); err == nil {
			fmt.Println("設定は整合しています")
		}
		return err
	default:
		return errors.New("未対応のコマンドです。--help を参照してください")
	}
}
func generate(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("render", flag.ContinueOnError)
	dry := fs.Bool("dry-run", false, "書き込まずに変更点を表示")
	diff := fs.Bool("diff", false, "差分だけを確認")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return errors.New("render の引数が不正です")
	}
	m, err := model.Load()
	if err != nil {
		return err
	}
	s, err := render.Read()
	if err != nil {
		return err
	}
	next, err := s.Plan(m, nil)
	if err != nil {
		return err
	}
	if err = validate.BeforeWrite(ctx, next); err != nil {
		return err
	}
	s.Diff(os.Stdout, next)
	if *dry || *diff {
		return nil
	}
	return next.Save(nil)
}
