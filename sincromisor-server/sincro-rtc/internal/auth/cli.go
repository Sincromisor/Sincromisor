package auth

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

// RunCLI はホスト運用用の認証CLIサブコマンド（create-bootstrap / create-recovery）を実行する。
//
// 生トークンはstdoutのみへ出力し、loggerへは操作種別・結果・対象ユーザーIDだけを記録する。
func RunCLI(ctx context.Context, args []string, stdout io.Writer, logger *slog.Logger) error {
	return runCLIWithClock(ctx, args, stdout, logger, time.Now)
}

func runCLIWithClock(
	ctx context.Context,
	args []string,
	stdout io.Writer,
	logger *slog.Logger,
	now func() time.Time,
) error {
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	if len(args) == 0 {
		return errors.New("auth subcommand is required: create-bootstrap or create-recovery")
	}
	switch args[0] {
	case "create-bootstrap":
		return runCreateBootstrap(ctx, args[1:], stdout, logger, now)
	case "create-recovery":
		return runCreateRecovery(ctx, args[1:], stdout, logger, now)
	default:
		return fmt.Errorf("unknown auth subcommand %q: expected create-bootstrap or create-recovery", args[0])
	}
}

func defaultCLIDBPath() string {
	if envPath := strings.TrimSpace(os.Getenv("SINCRO_AUTH_DB_PATH")); envPath != "" {
		return envPath
	}
	return config.DefaultAuthDBPath
}

func runCreateBootstrap(
	ctx context.Context,
	args []string,
	stdout io.Writer,
	logger *slog.Logger,
	now func() time.Time,
) error {
	fs := flag.NewFlagSet("sincro-rtc auth create-bootstrap", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dbPath := fs.String("db-path", defaultCLIDBPath(), "path to auth SQLite database")
	ttl := fs.Duration("ttl", DefaultBootstrapTTL, "bootstrap token lifetime")
	if err := fs.Parse(args); err != nil {
		return fmt.Errorf("parse create-bootstrap flags: %w", err)
	}
	if fs.NArg() != 0 {
		return errors.New("unexpected positional arguments for create-bootstrap")
	}
	if *ttl <= 0 {
		return errors.New("ttl must be positive")
	}

	store, err := OpenStore(*dbPath, now)
	if err != nil {
		logCLIAuthEvent(logger, "bootstrap_create", "failed", "")
		return err
	}
	defer func() { _ = store.Close() }()

	rawToken, invite, err := store.CreateBootstrapInvite(ctx, *ttl)
	if err != nil {
		logCLIAuthEvent(logger, "bootstrap_create", "failed", "")
		return err
	}
	logCLIAuthEvent(logger, "bootstrap_create", "success", "")
	_, err = fmt.Fprintf(
		stdout,
		"token=%s\npath=/auth/#bootstrap=%s\nexpires_at=%s\n",
		rawToken,
		rawToken,
		invite.ExpiresAt.UTC().Format(time.RFC3339),
	)
	return err
}

func runCreateRecovery(
	ctx context.Context,
	args []string,
	stdout io.Writer,
	logger *slog.Logger,
	now func() time.Time,
) error {
	fs := flag.NewFlagSet("sincro-rtc auth create-recovery", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dbPath := fs.String("db-path", defaultCLIDBPath(), "path to auth SQLite database")
	userID := fs.String("user-id", "", "target user ID for device recovery")
	ttl := fs.Duration("ttl", DefaultRecoveryTTL, "recovery token lifetime")
	if err := fs.Parse(args); err != nil {
		return fmt.Errorf("parse create-recovery flags: %w", err)
	}
	if fs.NArg() != 0 {
		return errors.New("unexpected positional arguments for create-recovery")
	}
	if strings.TrimSpace(*userID) == "" {
		return errors.New("user-id is required for create-recovery")
	}
	if *ttl <= 0 {
		return errors.New("ttl must be positive")
	}

	store, err := OpenStore(*dbPath, now)
	if err != nil {
		logCLIAuthEvent(logger, "recovery_create", "failed", *userID)
		return err
	}
	defer func() { _ = store.Close() }()

	rawToken, invite, err := store.CreateRecoveryInvite(ctx, strings.TrimSpace(*userID), "cli", *ttl)
	if err != nil {
		logCLIAuthEvent(logger, "recovery_create", "failed", strings.TrimSpace(*userID))
		return err
	}
	logCLIAuthEvent(logger, "recovery_create", "success", invite.TargetUserID)
	_, err = fmt.Fprintf(
		stdout,
		"user_id=%s\ntoken=%s\npath=/auth/#recovery=%s\nexpires_at=%s\n",
		invite.TargetUserID,
		rawToken,
		rawToken,
		invite.ExpiresAt.UTC().Format(time.RFC3339),
	)
	return err
}

func logCLIAuthEvent(logger *slog.Logger, action, outcome, targetUserID string) {
	attrs := []any{
		"event", "auth_event",
		"action", action,
		"outcome", outcome,
		"actor_user_id", "cli",
	}
	if targetUserID != "" {
		attrs = append(attrs, "target_user_id", targetUserID)
	}
	if outcome == "success" {
		logger.Info("auth cli operation", attrs...)
		return
	}
	logger.Warn("auth cli operation failed", attrs...)
}
