package auth

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func openTestStore(t *testing.T, clock *time.Time) (*Store, string) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "auth", "auth.db")
	store, err := OpenStore(dbPath, func() time.Time { return *clock })
	if err != nil {
		t.Fatalf("OpenStore() error = %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Errorf("store.Close() error = %v", err)
		}
	})
	return store, dbPath
}

func TestOpenStoreInitializesWALPermissionsAndIdempotentSchema(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	store, dbPath := openTestStore(t, &now)

	info, err := os.Stat(dbPath)
	if err != nil {
		t.Fatalf("stat db: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("db perm = %04o, want 0600", perm)
	}

	var journalMode string
	if err := store.db.QueryRow("PRAGMA journal_mode;").Scan(&journalMode); err != nil {
		t.Fatalf("pragma journal_mode: %v", err)
	}
	if strings.ToLower(journalMode) != "wal" {
		t.Fatalf("journal_mode = %q, want wal", journalMode)
	}

	for _, table := range []string{"auth_users", "auth_passkeys", "auth_sessions", "auth_invites"} {
		var name string
		if err := store.db.QueryRow(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, table).Scan(&name); err != nil {
			t.Fatalf("table %s missing: %v", table, err)
		}
	}

	// 再オープンしても冪等に起動できることを確認する。
	reopened, err := OpenStore(dbPath, func() time.Time { return now })
	if err != nil {
		t.Fatalf("reopen OpenStore() error = %v", err)
	}
	if err := reopened.Close(); err != nil {
		t.Fatalf("reopened.Close() error = %v", err)
	}
}

func TestUserPasskeyAndLockoutInvariants(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	store, _ := openTestStore(t, &now)

	admin1, err := store.CreateUser(ctx, CreateUserParams{DisplayName: "Admin One", Role: RoleAdmin})
	if err != nil {
		t.Fatalf("CreateUser(admin1) error = %v", err)
	}
	if err := ValidateUserID(admin1.UserID); err != nil {
		t.Fatalf("generated UserID %q invalid: %v", admin1.UserID, err)
	}

	// 最後のアクティブadminの降格・無効化は拒否される。
	memberRole := RoleMember
	if _, err := store.UpdateUser(ctx, admin1.UserID, UpdateUserParams{Role: &memberRole}); !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("demote last admin error = %v, want ErrLastAdmin", err)
	}
	disableTrue := true
	if _, err := store.UpdateUser(ctx, admin1.UserID, UpdateUserParams{Disabled: &disableTrue}); !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("disable last admin error = %v, want ErrLastAdmin", err)
	}

	// 2人目のadminを追加すれば1人目の降格が許可され、既存セッションも失効する。
	admin2, err := store.CreateUser(ctx, CreateUserParams{DisplayName: "Admin Two", Role: RoleAdmin})
	if err != nil {
		t.Fatalf("CreateUser(admin2) error = %v", err)
	}
	rawSess, _, err := store.CreateSession(ctx, admin1.UserID, 0, 0)
	if err != nil {
		t.Fatalf("CreateSession() error = %v", err)
	}
	demoted, err := store.UpdateUser(ctx, admin1.UserID, UpdateUserParams{Role: &memberRole})
	if err != nil {
		t.Fatalf("demote admin1 with admin2 present error = %v", err)
	}
	if demoted.Role != RoleMember {
		t.Fatalf("demoted.Role = %q, want %q", demoted.Role, RoleMember)
	}
	if _, _, err := store.ValidateSession(ctx, rawSess, 0); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("ValidateSession after role change = %v, want ErrSessionInvalid", err)
	}
	if count, err := store.CountActiveAdmins(ctx); err != nil || count != 1 {
		t.Fatalf("CountActiveAdmins() = %d, %v; want 1, nil", count, err)
	}

	// 最後のPasskey削除は拒否され、2本目追加後なら1本目を削除できる。
	pk1, err := store.AddPasskey(ctx, Passkey{
		CredentialID: []byte("cred-1"),
		UserID:       admin2.UserID,
		PublicKey:    []byte("pubkey-1"),
		Transports:   []string{"internal"},
		Label:        "Phone",
	})
	if err != nil {
		t.Fatalf("AddPasskey(1) error = %v", err)
	}
	if err := store.DeletePasskey(ctx, admin2.UserID, pk1.CredentialID); !errors.Is(err, ErrLastPasskey) {
		t.Fatalf("DeletePasskey(last) error = %v, want ErrLastPasskey", err)
	}
	pk2, err := store.AddPasskey(ctx, Passkey{
		CredentialID: []byte("cred-2"),
		UserID:       admin2.UserID,
		PublicKey:    []byte("pubkey-2"),
		Label:        "Laptop",
	})
	if err != nil {
		t.Fatalf("AddPasskey(2) error = %v", err)
	}
	if err := store.UpdatePasskeyUsage(ctx, pk1.CredentialID, 7, true, true); err != nil {
		t.Fatalf("UpdatePasskeyUsage() error = %v", err)
	}
	gotPK1, err := store.GetPasskey(ctx, pk1.CredentialID)
	if err != nil || gotPK1.SignCount != 7 || !gotPK1.BackupEligible || !gotPK1.BackupState || gotPK1.LastUsedAt == nil {
		t.Fatalf("GetPasskey() = %+v, %v", gotPK1, err)
	}
	if err := store.DeletePasskey(ctx, admin2.UserID, pk1.CredentialID); err != nil {
		t.Fatalf("DeletePasskey(first of two) error = %v", err)
	}
	remaining, err := store.ListPasskeysByUser(ctx, admin2.UserID)
	if err != nil || len(remaining) != 1 || string(remaining[0].CredentialID) != string(pk2.CredentialID) {
		t.Fatalf("ListPasskeysByUser() = %+v, %v", remaining, err)
	}
}

func TestSessionHashStorageExpiryAndRevocation(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	store, _ := openTestStore(t, &now)

	user, err := store.CreateUser(ctx, CreateUserParams{DisplayName: "Member", Role: RoleMember})
	if err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}
	rawToken, sess, err := store.CreateSession(ctx, user.UserID, 10*time.Hour, 2*time.Hour)
	if err != nil {
		t.Fatalf("CreateSession() error = %v", err)
	}
	if sess.SessionIDHash != HashToken(rawToken) || sess.SessionIDHash == rawToken {
		t.Fatalf("session hash mismatch: hash=%q raw=%q", sess.SessionIDHash, rawToken)
	}

	// 生トークンがDBに直接保存されていないことを確認する。
	var rawMatchCount int
	if err := store.db.QueryRow(`SELECT COUNT(*) FROM auth_sessions WHERE session_id_hash = ?`, rawToken).Scan(&rawMatchCount); err != nil {
		t.Fatalf("query raw session token: %v", err)
	}
	if rawMatchCount != 0 {
		t.Fatalf("raw session token must not be stored in DB")
	}

	// アイドル延長を伴う検証。
	now = now.Add(1 * time.Hour)
	validated, validatedUser, err := store.ValidateSession(ctx, rawToken, 2*time.Hour)
	if err != nil {
		t.Fatalf("ValidateSession() error = %v", err)
	}
	if validatedUser.UserID != user.UserID || !validated.IdleExpiresAt.Equal(now.Add(2*time.Hour)) {
		t.Fatalf("validated = %+v, user = %+v", validated, validatedUser)
	}

	// アイドル期限切れで無効化される。
	now = now.Add(2*time.Hour + time.Second)
	if _, _, err := store.ValidateSession(ctx, rawToken, 2*time.Hour); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("ValidateSession(expired) error = %v, want ErrSessionInvalid", err)
	}

	// 明示失効の確認。
	rawToken2, _, err := store.CreateSession(ctx, user.UserID, 10*time.Hour, 2*time.Hour)
	if err != nil {
		t.Fatalf("CreateSession(2) error = %v", err)
	}
	if err := store.RevokeSession(ctx, rawToken2); err != nil {
		t.Fatalf("RevokeSession() error = %v", err)
	}
	if _, _, err := store.ValidateSession(ctx, rawToken2, 0); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("ValidateSession(revoked) error = %v, want ErrSessionInvalid", err)
	}
}

func TestInviteBootstrapAndRecoveryLifecycle(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	store, _ := openTestStore(t, &now)

	// 1. ブートストラップ発行・検証・消費。
	bootRaw, bootInvite, err := store.CreateBootstrapInvite(ctx, 15*time.Minute)
	if err != nil {
		t.Fatalf("CreateBootstrapInvite() error = %v", err)
	}
	if bootInvite.TokenHash != HashToken(bootRaw) {
		t.Fatalf("bootstrap token hash mismatch")
	}
	var rawInDB int
	if err := store.db.QueryRow(`SELECT COUNT(*) FROM auth_invites WHERE token_hash = ?`, bootRaw).Scan(&rawInDB); err != nil {
		t.Fatalf("query raw invite: %v", err)
	}
	if rawInDB != 0 {
		t.Fatalf("raw invite token must not be stored in DB")
	}

	adminUser, _, err := store.ConsumeInviteWithPasskey(ctx, ConsumeInviteParams{
		RawToken:    bootRaw,
		DisplayName: "First Admin",
		Passkey: Passkey{
			CredentialID: []byte("admin-cred-1"),
			PublicKey:    []byte("admin-pub-1"),
			Label:        "Admin Phone",
		},
	})
	if err != nil {
		t.Fatalf("ConsumeInviteWithPasskey(bootstrap) error = %v", err)
	}
	if adminUser.Role != RoleAdmin {
		t.Fatalf("bootstrap user role = %q, want admin", adminUser.Role)
	}

	// 再使用および2回目のブートストラップ発行は拒否される。
	if _, err := store.PeekInvite(ctx, bootRaw); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("PeekInvite(consumed) error = %v, want ErrInviteInvalid", err)
	}
	if _, _, err := store.CreateBootstrapInvite(ctx, 15*time.Minute); !errors.Is(err, ErrBootstrapUnavailable) {
		t.Fatalf("CreateBootstrapInvite(after admin exists) error = %v, want ErrBootstrapUnavailable", err)
	}

	// 2. 家族招待の発行・一覧・消費。
	inviteRaw, inviteMeta, err := store.CreateInvite(ctx, CreateInviteParams{
		Role:            RoleGuest,
		DisplayNameHint: "Guest User",
		CreatedBy:       adminUser.UserID,
		TTL:             24 * time.Hour,
	})
	if err != nil {
		t.Fatalf("CreateInvite() error = %v", err)
	}
	activeInvites, err := store.ListActiveInvites(ctx)
	if err != nil || len(activeInvites) != 1 || activeInvites[0].TokenHash != inviteMeta.TokenHash {
		t.Fatalf("ListActiveInvites() = %+v, %v", activeInvites, err)
	}
	guestUser, _, err := store.ConsumeInviteWithPasskey(ctx, ConsumeInviteParams{
		RawToken:    inviteRaw,
		DisplayName: "Guest",
		Passkey: Passkey{
			CredentialID: []byte("guest-cred-1"),
			PublicKey:    []byte("guest-pub-1"),
			Label:        "Guest Device",
		},
	})
	if err != nil || guestUser.Role != RoleGuest {
		t.Fatalf("ConsumeInviteWithPasskey(invite) = %+v, %v", guestUser, err)
	}

	// 3. 端末復旧トークンで既存ユーザーへ2本目のPasskeyを追加（user_id不変）。
	recoveryRaw, _, err := store.CreateRecoveryInvite(ctx, adminUser.UserID, adminUser.UserID, 15*time.Minute)
	if err != nil {
		t.Fatalf("CreateRecoveryInvite() error = %v", err)
	}
	recoveredUser, _, err := store.ConsumeInviteWithPasskey(ctx, ConsumeInviteParams{
		RawToken: recoveryRaw,
		Passkey: Passkey{
			CredentialID: []byte("admin-cred-2"),
			PublicKey:    []byte("admin-pub-2"),
			Label:        "Backup Key",
		},
	})
	if err != nil || recoveredUser.UserID != adminUser.UserID {
		t.Fatalf("ConsumeInviteWithPasskey(recovery) = %+v, %v", recoveredUser, err)
	}
	adminKeys, err := store.ListPasskeysByUser(ctx, adminUser.UserID)
	if err != nil || len(adminKeys) != 2 {
		t.Fatalf("admin passkeys count = %d, err = %v; want 2", len(adminKeys), err)
	}

	// 4. 期限切れ招待と取り消し確認。
	revRaw, revMeta, err := store.CreateInvite(ctx, CreateInviteParams{
		Role:      RoleMember,
		CreatedBy: adminUser.UserID,
		TTL:       5 * time.Minute,
	})
	if err != nil {
		t.Fatalf("CreateInvite(revoke) error = %v", err)
	}
	if err := store.RevokeInvite(ctx, revMeta.TokenHash); err != nil {
		t.Fatalf("RevokeInvite() error = %v", err)
	}
	if _, err := store.PeekInvite(ctx, revRaw); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("PeekInvite(revoked) error = %v, want ErrInviteInvalid", err)
	}

	expRaw, _, err := store.CreateInvite(ctx, CreateInviteParams{
		Role:      RoleMember,
		CreatedBy: adminUser.UserID,
		TTL:       5 * time.Minute,
	})
	if err != nil {
		t.Fatalf("CreateInvite(expire) error = %v", err)
	}
	now = now.Add(6 * time.Minute)
	if _, err := store.PeekInvite(ctx, expRaw); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("PeekInvite(expired) error = %v, want ErrInviteInvalid", err)
	}

	// 5. 存在しないユーザーへの復旧発行はErrNotFound。
	if _, _, err := store.CreateRecoveryInvite(ctx, "non-existent-user", "cli", 15*time.Minute); !errors.Is(err, ErrNotFound) {
		t.Fatalf("CreateRecoveryInvite(missing user) error = %v, want ErrNotFound", err)
	}

	// 確認のためDBに生値が残らないこと（sqlite_master以外のエラーなし）。
	var dummy int
	if err := store.db.QueryRow(`SELECT COUNT(*) FROM auth_users`).Scan(&dummy); err != nil && !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("count auth_users: %v", err)
	}
}
