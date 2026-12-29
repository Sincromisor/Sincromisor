package auth

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/go-webauthn/webauthn/webauthn"
)

const (
	// DefaultChallengeTTL はWebAuthn登録・ログインチャレンジの有効期限（5分）である。
	DefaultChallengeTTL = 5 * time.Minute
	// DefaultChallengeCapacity はプロセス内チャレンジストアの上限件数（1024件）である。
	DefaultChallengeCapacity = 1024
	challengeSweepInterval   = 1 * time.Minute
)

var (
	// ErrChallengeInvalid はチャレンジIDが不在・期限切れ・種別不一致であることを表す。
	ErrChallengeInvalid = errors.New("webauthn challenge is invalid or expired")
	// ErrChallengeCapacityExceeded は進行中チャレンジ数が上限に達していることを表す。
	ErrChallengeCapacityExceeded = errors.New("webauthn challenge capacity exceeded")
)

// ChallengeKind はチャレンジがどのWebAuthnセレモニーに紐づくかを区別する。
type ChallengeKind string

const (
	// ChallengeKindRegister は招待・ブートストラップ・復旧トークンによる登録セレモニーを表す。
	ChallengeKindRegister ChallengeKind = "register"
	// ChallengeKindLogin はPasskeyサインインセレモニーを表す。
	ChallengeKindLogin ChallengeKind = "login"
	// ChallengeKindAddPasskey は認証済みユーザーによる追加Passkey登録セレモニーを表す。
	ChallengeKindAddPasskey ChallengeKind = "add_passkey"
)

// ChallengeEntry は検証待ちのWebAuthnチャレンジ状態と付随文脈を保持する。
type ChallengeEntry struct {
	Kind        ChallengeKind
	SessionData webauthn.SessionData
	UserID      string
	DisplayName string
	InviteToken string
	InviteKind  InviteKind
	ExpiresAt   time.Time
}

// ChallengeStore は有界TTL・ワンタイム消費のプロセス内WebAuthnチャレンジストアを所有する。
//
// バックグラウンド掃除goroutineはctxのキャンセルで終了し、呼び出し元はWaitで終了待機する。
// muがentriesマップ全体を保護し、ロック保持中の外部I/Oは行わない。
type ChallengeStore struct {
	mu       sync.Mutex
	entries  map[string]ChallengeEntry
	ttl      time.Duration
	capacity int
	now      func() time.Time
	done     chan struct{}
}

// NewChallengeStore は有界TTLチャレンジストアを起動し、ctx終了まで定期掃除を行う。
func NewChallengeStore(
	ctx context.Context,
	ttl time.Duration,
	capacity int,
	now func() time.Time,
) *ChallengeStore {
	if ttl <= 0 {
		ttl = DefaultChallengeTTL
	}
	if capacity <= 0 {
		capacity = DefaultChallengeCapacity
	}
	if now == nil {
		now = time.Now
	}
	store := &ChallengeStore{
		entries:  make(map[string]ChallengeEntry),
		ttl:      ttl,
		capacity: capacity,
		now:      now,
		done:     make(chan struct{}),
	}
	if ctx == nil {
		close(store.done)
		return store
	}
	// 掃除goroutineはctx終了時に必ず停止し、doneクローズでWaitへ完了を通知する。
	go store.sweepLoop(ctx)
	return store
}

// Wait はバックグラウンド掃除goroutineの終了を待つ。
func (s *ChallengeStore) Wait() {
	if s == nil {
		return
	}
	<-s.done
}

// Put は新規チャレンジを保存し、不透明なchallenge_idを返す。期限切れを掃除したうえで上限超過を拒否する。
func (s *ChallengeStore) Put(entry ChallengeEntry) (string, error) {
	id, err := GenerateToken()
	if err != nil {
		return "", err
	}
	now := s.now().UTC()
	s.mu.Lock()
	defer s.mu.Unlock()

	s.pruneExpiredLocked(now)
	if len(s.entries) >= s.capacity {
		return "", ErrChallengeCapacityExceeded
	}
	entry.ExpiresAt = now.Add(s.ttl)
	s.entries[id] = entry
	return id, nil
}

// Consume はchallenge_idを1回限りで取り出して削除する。期限切れ・種別不一致はErrChallengeInvalidを返す。
func (s *ChallengeStore) Consume(id string, expectedKind ChallengeKind) (ChallengeEntry, error) {
	if id == "" {
		return ChallengeEntry{}, ErrChallengeInvalid
	}
	now := s.now().UTC()
	s.mu.Lock()
	defer s.mu.Unlock()

	entry, ok := s.entries[id]
	if !ok {
		return ChallengeEntry{}, ErrChallengeInvalid
	}
	delete(s.entries, id)
	if entry.Kind != expectedKind || !now.Before(entry.ExpiresAt) {
		return ChallengeEntry{}, ErrChallengeInvalid
	}
	return entry, nil
}

// Len は現在保持しているチャレンジ件数を返す（主にテスト・監視用）。
func (s *ChallengeStore) Len() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.entries)
}

func (s *ChallengeStore) pruneExpiredLocked(now time.Time) {
	for id, entry := range s.entries {
		if !now.Before(entry.ExpiresAt) {
			delete(s.entries, id)
		}
	}
}

func (s *ChallengeStore) sweepLoop(ctx context.Context) {
	defer close(s.done)
	ticker := time.NewTicker(challengeSweepInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			s.mu.Lock()
			clear(s.entries)
			s.mu.Unlock()
			return
		case <-ticker.C:
			s.mu.Lock()
			s.pruneExpiredLocked(s.now().UTC())
			s.mu.Unlock()
		}
	}
}
