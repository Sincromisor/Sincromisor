package auth

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func extractLineValue(output, prefix string) string {
	for _, line := range strings.Split(strings.TrimSpace(output), "\n") {
		if value, ok := strings.CutPrefix(line, prefix); ok {
			return value
		}
	}
	return ""
}

func TestRunCLIBootstrapAndRecovery(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 28, 15, 0, 0, 0, time.UTC)
	dbPath := filepath.Join(t.TempDir(), "auth", "auth.db")

	var stdout, logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))

	// 1. 初回create-bootstrapは成功し、生トークンはstdoutのみ・ログには出ない。
	err := runCLIWithClock(ctx, []string{"create-bootstrap", "--db-path", dbPath}, &stdout, logger, func() time.Time { return now })
	if err != nil {
		t.Fatalf("create-bootstrap error = %v", err)
	}
	bootToken := extractLineValue(stdout.String(), "token=")
	if bootToken == "" {
		t.Fatalf("stdout missing token=: %q", stdout.String())
	}
	if !strings.Contains(stdout.String(), "path=/auth/#bootstrap="+bootToken) {
		t.Fatalf("stdout missing bootstrap fragment: %q", stdout.String())
	}
	if strings.Contains(logBuf.String(), bootToken) {
		t.Fatalf("structured log leaked raw bootstrap token: %s", logBuf.String())
	}
	if !strings.Contains(logBuf.String(), `"event":"auth_event"`) || !strings.Contains(logBuf.String(), `"action":"bootstrap_create"`) {
		t.Fatalf("structured log missing auth_event: %s", logBuf.String())
	}

	// トークンがハッシュ化保存され、消費でadmin作成できることを確認。
	store, err := OpenStore(dbPath, func() time.Time { return now })
	if err != nil {
		t.Fatalf("OpenStore() error = %v", err)
	}
	adminUser, _, err := store.ConsumeInviteWithPasskey(ctx, ConsumeInviteParams{
		RawToken:    bootToken,
		DisplayName: "Root Admin",
		Passkey: Passkey{
			CredentialID: []byte("root-cred"),
			PublicKey:    []byte("root-pub"),
		},
	})
	if err != nil {
		t.Fatalf("ConsumeInviteWithPasskey() error = %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("store.Close() error = %v", err)
	}

	// 2. admin登録後のcreate-bootstrapはErrBootstrapUnavailableで拒否される。
	stdout.Reset()
	err = runCLIWithClock(ctx, []string{"create-bootstrap", "--db-path", dbPath}, &stdout, logger, func() time.Time { return now })
	if !errors.Is(err, ErrBootstrapUnavailable) {
		t.Fatalf("second create-bootstrap error = %v, want ErrBootstrapUnavailable", err)
	}

	// 3. 存在しないユーザーへのcreate-recoveryはErrNotFoundで拒否される。
	stdout.Reset()
	err = runCLIWithClock(ctx, []string{"create-recovery", "--db-path", dbPath, "--user-id", "missing-user"}, &stdout, logger, func() time.Time { return now })
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("create-recovery(missing) error = %v, want ErrNotFound", err)
	}

	// 4. 既存ユーザーへのcreate-recoveryは成功し、ハッシュ保存されログへ生トークンが出ない。
	stdout.Reset()
	logBuf.Reset()
	err = runCLIWithClock(ctx, []string{"create-recovery", "--db-path", dbPath, "--user-id", adminUser.UserID}, &stdout, logger, func() time.Time { return now })
	if err != nil {
		t.Fatalf("create-recovery error = %v", err)
	}
	recoveryToken := extractLineValue(stdout.String(), "token=")
	if recoveryToken == "" {
		t.Fatalf("stdout missing recovery token=: %q", stdout.String())
	}
	if !strings.Contains(stdout.String(), "path=/auth/#recovery="+recoveryToken) {
		t.Fatalf("stdout missing recovery fragment: %q", stdout.String())
	}
	if strings.Contains(logBuf.String(), recoveryToken) {
		t.Fatalf("structured log leaked raw recovery token: %s", logBuf.String())
	}

	store, err = OpenStore(dbPath, func() time.Time { return now })
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer func() { _ = store.Close() }()
	peeked, err := store.PeekInvite(ctx, recoveryToken)
	if err != nil {
		t.Fatalf("PeekInvite(recovery) error = %v", err)
	}
	if peeked.Kind != InviteKindRecovery || peeked.TargetUserID != adminUser.UserID || peeked.TokenHash != HashToken(recoveryToken) {
		t.Fatalf("peeked recovery invite = %+v", peeked)
	}
}

func TestRunCLIListUsersRevokeSessionsAndOriginURL(t *testing.T) {
	t.Setenv("SINCRO_AUTH_ORIGINS", "https://sincro.home.arpa,https://alt.home.arpa")
	ctx := context.Background()
	now := time.Date(2026, 12, 30, 1, 0, 0, 0, time.UTC)
	dbPath := filepath.Join(t.TempDir(), "auth", "auth.db")

	var stdout, logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))

	// 1. ユーザー0件のlist-usersは空案内を返す。
	if err := runCLIWithClock(ctx, []string{"list-users", "--db-path", dbPath}, &stdout, logger, func() time.Time { return now }); err != nil {
		t.Fatalf("list-users(empty) error = %v", err)
	}
	if strings.TrimSpace(stdout.String()) != "no users found" {
		t.Fatalf("list-users(empty) stdout = %q", stdout.String())
	}

	// 2. SINCRO_AUTH_ORIGINS設定時はcreate-bootstrapに完全url=が併記される。
	stdout.Reset()
	if err := runCLIWithClock(ctx, []string{"create-bootstrap", "--db-path", dbPath}, &stdout, logger, func() time.Time { return now }); err != nil {
		t.Fatalf("create-bootstrap error = %v", err)
	}
	bootToken := extractLineValue(stdout.String(), "token=")
	wantURL := "https://sincro.home.arpa/auth/#bootstrap=" + bootToken
	if gotURL := extractLineValue(stdout.String(), "url="); gotURL != wantURL {
		t.Fatalf("bootstrap url= %q, want %q", gotURL, wantURL)
	}

	// ユーザーとアクティブセッションを作成してlist-users・revoke-sessionsを検証する。
	store, err := OpenStore(dbPath, func() time.Time { return now })
	if err != nil {
		t.Fatalf("OpenStore() error = %v", err)
	}
	adminUser, _, err := store.ConsumeInviteWithPasskey(ctx, ConsumeInviteParams{
		RawToken:    bootToken,
		DisplayName: "Admin One",
		Passkey: Passkey{
			CredentialID: []byte("admin-cred"),
			PublicKey:    []byte("admin-pub"),
		},
	})
	if err != nil {
		t.Fatalf("ConsumeInviteWithPasskey() error = %v", err)
	}
	sessToken, _, err := store.CreateSession(ctx, adminUser.UserID, DefaultSessionAbsoluteTTL, DefaultSessionIdleTTL)
	if err != nil {
		t.Fatalf("CreateSession() error = %v", err)
	}
	if err := store.Close(); err != nil {
		t.Fatalf("store.Close() error = %v", err)
	}

	stdout.Reset()
	if err := runCLIWithClock(ctx, []string{"list-users", "--db-path", dbPath}, &stdout, logger, func() time.Time { return now }); err != nil {
		t.Fatalf("list-users error = %v", err)
	}
	if !strings.Contains(stdout.String(), adminUser.UserID+"\tadmin\tactive\t1\tAdmin One") {
		t.Fatalf("list-users output missing user row: %q", stdout.String())
	}

	stdout.Reset()
	logBuf.Reset()
	if err := runCLIWithClock(ctx, []string{"revoke-sessions", "--db-path", dbPath, "--user-id", adminUser.UserID}, &stdout, logger, func() time.Time { return now }); err != nil {
		t.Fatalf("revoke-sessions error = %v", err)
	}
	if got := extractLineValue(stdout.String(), "revoked_sessions="); got != "1" {
		t.Fatalf("revoked_sessions = %q, want 1", got)
	}
	if !strings.Contains(logBuf.String(), `"action":"session_revoke"`) {
		t.Fatalf("revoke-sessions missing auth_event log: %s", logBuf.String())
	}

	// セッションが実際に失効したことを確認する。
	store, err = OpenStore(dbPath, func() time.Time { return now })
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer func() { _ = store.Close() }()
	if _, _, err := store.ValidateSession(ctx, sessToken, 0); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("ValidateSession after revoke-sessions = %v, want ErrSessionInvalid", err)
	}

	// 3. 不正形式の--user-idはOpenStoreやログ記録前に拒否され、生引数がJSONLへ出力されない。
	secretInput := "secret token with spaces/should-not-log"
	for _, cmd := range []string{"create-recovery", "revoke-sessions"} {
		logBuf.Reset()
		err := runCLIWithClock(ctx, []string{cmd, "--db-path", dbPath, "--user-id", secretInput}, &stdout, logger, func() time.Time { return now })
		if !errors.Is(err, ErrInvalidInput) {
			t.Fatalf("%s(invalid user_id) error = %v, want ErrInvalidInput", cmd, err)
		}
		if strings.Contains(logBuf.String(), "secret") {
			t.Fatalf("%s leaked raw invalid user_id into log: %s", cmd, logBuf.String())
		}
	}
}
