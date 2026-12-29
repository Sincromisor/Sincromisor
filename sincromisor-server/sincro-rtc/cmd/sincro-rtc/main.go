// Command sincro-rtc は構築済みフロントエンドとPionのRTCサービスを同一オリジンで提供する。
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/auth"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/media/synthdecode"
)

func main() {
	isAuthCLI := len(os.Args) > 1 && os.Args[1] == "auth"
	if err := run(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			config.PrintHelp(os.Stdout)
			return
		}
		attrs := startupFailureLogAttrs(err, isAuthCLI)
		msg := "sincro-rtc startup failed"
		if isAuthCLI {
			msg = "sincro-rtc auth cli failed"
		}
		newJSONLogger(os.Stderr).Error(msg, attrs...)
		os.Exit(1)
	}
}

// startupFailureLogAttrs は設定値やURL・生トークンを文字列化せず、
// 終了理由・対象フラグ・固定の診断理由コードと安全な案内文だけをログ属性として組み立てる。
func startupFailureLogAttrs(err error, isAuthCLI bool) []any {
	reason := "startup_failed"
	if isAuthCLI {
		reason = "cli_failed"
	}
	attrs := []any{"reason", reason}
	cause := err
	var invalid *config.FlagError
	if errors.As(err, &invalid) {
		attrs = append(attrs, "flag", invalid.Name)
		cause = invalid.Err
	}
	if code := config.ValidationCode(err); code != "" {
		attrs = append(attrs, "detail_code", code)
	} else if code, hint := auth.SafeCLIErrorDetail(err); code != "" {
		attrs = append(attrs, "detail_code", code, "hint", hint)
	}
	attrs = append(attrs, "error_type", fmt.Sprintf("%T", cause))
	return append(attrs, synthdecode.DiagnosticAttrs(err)...)
}

// run はauth運用CLIサブコマンドまたは本番用のRTCサーバー起動へ振り分ける。
// 設定と依存の検証はrunWithBoundaries、通信の提供と終了はserveが担当し、失敗はmainへ返す。
func run(args []string) error {
	if len(args) > 0 && args[0] == "auth" {
		return auth.RunCLI(context.Background(), args[1:], os.Stdout, newJSONLogger(os.Stderr))
	}
	return runWithBoundaries(args, synthdecode.ExecRunner{}, serve)
}
