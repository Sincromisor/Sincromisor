package main

import (
	"context"
	"errors"
	"flag"
	"os"
	"sincromisor/config/internal/doctor"
)

func diagnose(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("doctor", flag.ContinueOnError)
	var opt doctor.Options
	fs.BoolVar(&opt.Preflight, "preflight", false, "起動前診断だけを実行")
	fs.BoolVar(&opt.Distributed, "distributed", false, "参加状態とノード間の経路を確認")
	fs.BoolVar(&opt.External, "check-external", false, "外部 API の TCP 疎通を確認")
	json := fs.Bool("json", false, "JSON 出力")
	if err := fs.Parse(args); err != nil {
		return err
	}
	failed, err := doctor.Diagnose(ctx, opt).Print(os.Stdout, *json)
	if err != nil {
		return err
	}
	if failed {
		return errors.New("診断で異常を検出しました")
	}
	return nil
}
