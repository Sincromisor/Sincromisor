package auth

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestChallengeStoreTTLOneTimeCapacityAndShutdown(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	store := NewChallengeStore(ctx, 5*time.Minute, 2, func() time.Time { return now })

	id1, err := store.Put(ChallengeEntry{Kind: ChallengeKindLogin})
	if err != nil {
		t.Fatalf("Put(1) error = %v", err)
	}
	id2, err := store.Put(ChallengeEntry{Kind: ChallengeKindRegister})
	if err != nil {
		t.Fatalf("Put(2) error = %v", err)
	}
	// 容量上限超過は拒否される。
	if _, err := store.Put(ChallengeEntry{Kind: ChallengeKindLogin}); !errors.Is(err, ErrChallengeCapacityExceeded) {
		t.Fatalf("Put(3 over capacity) error = %v, want ErrChallengeCapacityExceeded", err)
	}

	// 種別不一致でもワンタイム消費されて再試行できない。
	if _, err := store.Consume(id1, ChallengeKindRegister); !errors.Is(err, ErrChallengeInvalid) {
		t.Fatalf("Consume(wrong kind) error = %v, want ErrChallengeInvalid", err)
	}
	if _, err := store.Consume(id1, ChallengeKindLogin); !errors.Is(err, ErrChallengeInvalid) {
		t.Fatalf("Consume(reused after wrong kind) error = %v, want ErrChallengeInvalid", err)
	}

	// 期限切れは拒否され、新規登録時に掃除される。
	now = now.Add(5*time.Minute + time.Second)
	if _, err := store.Consume(id2, ChallengeKindRegister); !errors.Is(err, ErrChallengeInvalid) {
		t.Fatalf("Consume(expired) error = %v, want ErrChallengeInvalid", err)
	}

	id3, err := store.Put(ChallengeEntry{Kind: ChallengeKindLogin, UserID: "u1"})
	if err != nil {
		t.Fatalf("Put(3 after prune) error = %v", err)
	}
	got, err := store.Consume(id3, ChallengeKindLogin)
	if err != nil || got.UserID != "u1" {
		t.Fatalf("Consume(valid) = %+v, %v", got, err)
	}

	cancel()
	store.Wait()
	if store.Len() != 0 {
		t.Fatalf("Len() after shutdown = %d, want 0", store.Len())
	}
}
