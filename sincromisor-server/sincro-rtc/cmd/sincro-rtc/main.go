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
	if err := run(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			config.PrintHelp(os.Stdout)
			return
		}
		// 設定値やURLを含む起動例外を文字列化せず、終了理由と例外の型を残す。
		attrs := []any{"reason", "startup_failed"}
		cause := err
		var invalid *config.FlagError
		if errors.As(err, &invalid) {
			attrs = append(attrs, "flag", invalid.Name)
			cause = invalid.Err
		}
		attrs = append(attrs, "error_type", fmt.Sprintf("%T", cause))
		newJSONLogger(os.Stderr).Error("sincro-rtc startup failed", append(attrs, synthdecode.DiagnosticAttrs(err)...)...)
		os.Exit(1)
	}
}

// run はauth運用CLIサブコマンドまたは本番用のRTCサーバー起動へ振り分ける。
// 設定と依存の検証はrunWithBoundaries、通信の提供と終了はserveが担当し、失敗はmainへ返す。
func run(args []string) error {
	if len(args) > 0 && args[0] == "auth" {
		return auth.RunCLI(context.Background(), args[1:], os.Stdout, newJSONLogger(os.Stderr))
	}
	return runWithBoundaries(args, synthdecode.ExecRunner{}, serve)
}
