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

// CLIError はホスト運用CLIの入力不備や未対応サブコマンドを、生値を含まない固定コードと案内文で表す。
type CLIError struct {
	Code string
	Hint string
}

// Error は固定の案内文を返す。
func (e *CLIError) Error() string { return e.Hint }

// SafeCLIErrorDetail はCLIおよび認証ストア由来のエラーから、機密値や環境パスを含まない診断コードと案内文を返す。
func SafeCLIErrorDetail(err error) (string, string) {
	var cliErr *CLIError
	if errors.As(err, &cliErr) {
		return cliErr.Code, cliErr.Hint
	}
	switch {
	case errors.Is(err, ErrBootstrapUnavailable):
		return "bootstrap_unavailable", "an active administrator already exists; sign in with a passkey or run create-recovery"
	case errors.Is(err, ErrNotFound):
		return "user_not_found", "target user_id was not found in the auth store"
	case errors.Is(err, ErrInvalidInput):
		return "invalid_input", "check user_id and command parameters"
	default:
		return "", ""
	}
}

// RunCLI はホスト運用用の認証CLIサブコマンドを実行する。
//
// 対応サブコマンドは create-bootstrap / create-recovery / list-users / revoke-sessions である。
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
		return &CLIError{
			Code: "auth_subcommand_required",
			Hint: "auth subcommand is required: create-bootstrap, create-recovery, list-users, or revoke-sessions",
		}
	}
	switch args[0] {
	case "create-bootstrap":
		return runCreateBootstrap(ctx, args[1:], stdout, logger, now)
	case "create-recovery":
		return runCreateRecovery(ctx, args[1:], stdout, logger, now)
	case "list-users":
		return runListUsers(ctx, args[1:], stdout, logger, now)
	case "revoke-sessions":
		return runRevokeSessions(ctx, args[1:], stdout, logger, now)
	default:
		return &CLIError{
			Code: "auth_unknown_subcommand",
			Hint: "unknown auth subcommand: expected create-bootstrap, create-recovery, list-users, or revoke-sessions",
		}
	}
}

func defaultCLIDBPath() string {
	if envPath := strings.TrimSpace(os.Getenv("SINCRO_AUTH_DB_PATH")); envPath != "" {
		return envPath
	}
	return config.DefaultAuthDBPath
}

func defaultCLIOrigin() string {
	return config.FirstValidAuthOrigin(os.Getenv("SINCRO_AUTH_ORIGINS"))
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
		return &CLIError{Code: "invalid_cli_flags", Hint: "invalid flags for create-bootstrap; expected [--db-path <path>] [--ttl <duration>]"}
	}
	if fs.NArg() != 0 {
		return &CLIError{Code: "unexpected_positional_args", Hint: "create-bootstrap does not accept positional arguments"}
	}
	if *ttl <= 0 {
		return &CLIError{Code: "invalid_ttl", Hint: "ttl must be positive"}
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
	invitePath := "/auth/#bootstrap=" + rawToken
	return writeInviteCLIOutput(stdout, "", rawToken, invitePath, invite.ExpiresAt)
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
		return &CLIError{Code: "invalid_cli_flags", Hint: "invalid flags for create-recovery; expected --user-id <id> [--db-path <path>] [--ttl <duration>]"}
	}
	if fs.NArg() != 0 {
		return &CLIError{Code: "unexpected_positional_args", Hint: "create-recovery does not accept positional arguments"}
	}
	trimmedUserID := strings.TrimSpace(*userID)
	if trimmedUserID == "" {
		return &CLIError{Code: "user_id_required", Hint: "user-id is required for create-recovery"}
	}
	if err := ValidateUserID(trimmedUserID); err != nil {
		// 未検証の生引数が誤って秘密値を含む可能性を避け、target_user_idは記録しない。
		logCLIAuthEvent(logger, "recovery_create", "failed", "")
		return err
	}
	if *ttl <= 0 {
		return &CLIError{Code: "invalid_ttl", Hint: "ttl must be positive"}
	}

	store, err := OpenStore(*dbPath, now)
	if err != nil {
		logCLIAuthEvent(logger, "recovery_create", "failed", trimmedUserID)
		return err
	}
	defer func() { _ = store.Close() }()

	rawToken, invite, err := store.CreateRecoveryInvite(ctx, trimmedUserID, "cli", *ttl)
	if err != nil {
		logCLIAuthEvent(logger, "recovery_create", "failed", trimmedUserID)
		return err
	}
	logCLIAuthEvent(logger, "recovery_create", "success", invite.TargetUserID)
	invitePath := "/auth/#recovery=" + rawToken
	return writeInviteCLIOutput(stdout, invite.TargetUserID, rawToken, invitePath, invite.ExpiresAt)
}

func runListUsers(
	ctx context.Context,
	args []string,
	stdout io.Writer,
	logger *slog.Logger,
	now func() time.Time,
) error {
	fs := flag.NewFlagSet("sincro-rtc auth list-users", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dbPath := fs.String("db-path", defaultCLIDBPath(), "path to auth SQLite database")
	if err := fs.Parse(args); err != nil {
		return &CLIError{Code: "invalid_cli_flags", Hint: "invalid flags for list-users; expected [--db-path <path>]"}
	}
	if fs.NArg() != 0 {
		return &CLIError{Code: "unexpected_positional_args", Hint: "list-users does not accept positional arguments"}
	}

	store, err := OpenStore(*dbPath, now)
	if err != nil {
		logCLIAuthEvent(logger, "list_users", "failed", "")
		return err
	}
	defer func() { _ = store.Close() }()

	users, err := store.ListUsers(ctx)
	if err != nil {
		logCLIAuthEvent(logger, "list_users", "failed", "")
		return err
	}
	if len(users) == 0 {
		logCLIAuthEvent(logger, "list_users", "success", "")
		_, err = fmt.Fprintln(stdout, "no users found")
		return err
	}
	if _, err := fmt.Fprintln(stdout, "USER_ID\tROLE\tSTATUS\tPASSKEYS\tDISPLAY_NAME"); err != nil {
		return err
	}
	for _, user := range users {
		keys, keyErr := store.ListPasskeysByUser(ctx, user.UserID)
		if keyErr != nil {
			logCLIAuthEvent(logger, "list_users", "failed", user.UserID)
			return keyErr
		}
		status := "active"
		if !user.IsActive() {
			status = "disabled"
		}
		if _, err := fmt.Fprintf(
			stdout,
			"%s\t%s\t%s\t%d\t%s\n",
			user.UserID,
			user.Role,
			status,
			len(keys),
			user.DisplayName,
		); err != nil {
			return err
		}
	}
	logCLIAuthEvent(logger, "list_users", "success", "")
	return nil
}

func runRevokeSessions(
	ctx context.Context,
	args []string,
	stdout io.Writer,
	logger *slog.Logger,
	now func() time.Time,
) error {
	fs := flag.NewFlagSet("sincro-rtc auth revoke-sessions", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dbPath := fs.String("db-path", defaultCLIDBPath(), "path to auth SQLite database")
	userID := fs.String("user-id", "", "target user ID whose active sessions will be revoked")
	if err := fs.Parse(args); err != nil {
		return &CLIError{Code: "invalid_cli_flags", Hint: "invalid flags for revoke-sessions; expected --user-id <id> [--db-path <path>]"}
	}
	if fs.NArg() != 0 {
		return &CLIError{Code: "unexpected_positional_args", Hint: "revoke-sessions does not accept positional arguments"}
	}
	trimmedUserID := strings.TrimSpace(*userID)
	if trimmedUserID == "" {
		return &CLIError{Code: "user_id_required", Hint: "user-id is required for revoke-sessions"}
	}
	if err := ValidateUserID(trimmedUserID); err != nil {
		// 未検証の生引数が誤って秘密値を含む可能性を避け、target_user_idは記録しない。
		logCLIAuthEvent(logger, "session_revoke", "failed", "")
		return err
	}

	store, err := OpenStore(*dbPath, now)
	if err != nil {
		logCLIAuthEvent(logger, "session_revoke", "failed", trimmedUserID)
		return err
	}
	defer func() { _ = store.Close() }()

	revokedCount, err := store.RevokeUserSessionsWithCount(ctx, trimmedUserID)
	if err != nil {
		logCLIAuthEvent(logger, "session_revoke", "failed", trimmedUserID)
		return err
	}
	logCLIAuthEvent(logger, "session_revoke", "success", trimmedUserID)
	_, err = fmt.Fprintf(stdout, "user_id=%s\nrevoked_sessions=%d\n", trimmedUserID, revokedCount)
	return err
}

func writeInviteCLIOutput(
	stdout io.Writer,
	userID string,
	rawToken string,
	invitePath string,
	expiresAt time.Time,
) error {
	var b strings.Builder
	if userID != "" {
		fmt.Fprintf(&b, "user_id=%s\n", userID)
	}
	fmt.Fprintf(&b, "token=%s\npath=%s\n", rawToken, invitePath)
	if origin := defaultCLIOrigin(); origin != "" {
		fmt.Fprintf(&b, "url=%s%s\n", origin, invitePath)
	}
	fmt.Fprintf(&b, "expires_at=%s\n", expiresAt.UTC().Format(time.RFC3339))
	_, err := io.WriteString(stdout, b.String())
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
