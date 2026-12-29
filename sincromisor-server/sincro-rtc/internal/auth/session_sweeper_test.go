package auth

import (
	"bytes"
	"context"
	"log/slog"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestSessionSweeperDeletesExpiredSessionsAndStopsCleanly(t *testing.T) {
	var (
		mu      sync.Mutex
		current = time.Date(2026, 12, 30, 0, 0, 0, 0, time.UTC)
	)
	now := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return current
	}
	dbPath := filepath.Join(t.TempDir(), "auth.db")
	store, err := OpenStore(dbPath, now)
	if err != nil {
		t.Fatalf("OpenStore() error = %v", err)
	}
	defer func() { _ = store.Close() }()

	ctx := context.Background()
	user, err := store.CreateUser(ctx, CreateUserParams{DisplayName: "Sweep User", Role: RoleMember})
	if err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}
	expiredToken, _, err := store.CreateSession(ctx, user.UserID, 1*time.Hour, 1*time.Hour)
	if err != nil {
		t.Fatalf("CreateSession(expired) error = %v", err)
	}
	validToken, _, err := store.CreateSession(ctx, user.UserID, 48*time.Hour, 24*time.Hour)
	if err != nil {
		t.Fatalf("CreateSession(valid) error = %v", err)
	}

	// 2時間進めて片方のセッションを期限切れにする。
	mu.Lock()
	current = current.Add(2 * time.Hour)
	mu.Unlock()

	sweepCtx, cancel := context.WithCancel(ctx)
	var logBuf bytes.Buffer
	sweeper := StartSessionSweeper(sweepCtx, store, 5*time.Millisecond, slog.New(slog.NewJSONHandler(&logBuf, nil)))

	deadline := time.Now().Add(2 * time.Second)
	for {
		var count int
		if err := store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM auth_sessions`).Scan(&count); err != nil {
			t.Fatalf("count auth_sessions: %v", err)
		}
		if count == 1 {
			break
		}
		if time.Now().After(deadline) {
			cancel()
			sweeper.Wait()
			t.Fatalf("expired session was not cleaned up; remaining=%d", count)
		}
		time.Sleep(10 * time.Millisecond)
	}

	cancel()
	sweeper.Wait()

	if _, _, err := store.ValidateSession(ctx, expiredToken, 0); err == nil {
		t.Fatal("expired session unexpectedly validated")
	}
	if _, _, err := store.ValidateSession(ctx, validToken, 0); err != nil {
		t.Fatalf("valid session unexpectedly invalidated: %v", err)
	}
}
