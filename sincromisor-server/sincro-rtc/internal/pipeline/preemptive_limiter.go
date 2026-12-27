package pipeline

import (
	"sync"
	"time"
)

const (
	// defaultPreemptiveCooldown は連続キャンセル・失敗過多時に投機的生成を一時停止する時間である。
	defaultPreemptiveCooldown = 30 * time.Second
	// defaultPreemptiveFailureThreshold はクールダウンへ遷移する連続失敗・破棄回数のしきい値である。
	defaultPreemptiveFailureThreshold = 3
)

// PreemptiveLimiter はプロセス全体の同時投機上限、確定応答優先、連続失敗クールダウンを所有する。
//
// ロック順序の不変条件: limiter.mu は常に末端ロックとし、保持中に他のロック取得やI/Oを行わない。
// すべてのスロットはsync.Once付きリース経由で解放し、二重解放やリークを防ぐ。
type PreemptiveLimiter struct {
	mu               sync.Mutex
	maxConcurrent    int
	cooldownDuration time.Duration
	failureThreshold int
	now              func() time.Time

	activeSpeculative   int
	confirmedActive     int
	consecutiveFailures int
	cooldownUntil       time.Time
}

// NewPreemptiveLimiter はプロセス共有の投機的LLM生成リミッターを構築する。
// maxConcurrent が 1 未満の場合は 1 へ正規化し、now が nil なら time.Now（単調時計付き）を用いる。
func NewPreemptiveLimiter(maxConcurrent int, now func() time.Time) *PreemptiveLimiter {
	if maxConcurrent < 1 {
		maxConcurrent = 1
	}
	if now == nil {
		now = time.Now
	}
	return &PreemptiveLimiter{
		maxConcurrent:    maxConcurrent,
		cooldownDuration: defaultPreemptiveCooldown,
		failureThreshold: defaultPreemptiveFailureThreshold,
		now:              now,
	}
}

// ConfirmedLease は確定応答がLLM生成中であることをプロセス全体へ示す解放保証付きリースである。
type ConfirmedLease struct {
	limiter *PreemptiveLimiter
	once    sync.Once
}

// AcquireConfirmed は確定応答の生成枠を無条件で記録する。確定応答は常に投機より最優先される。
func (l *PreemptiveLimiter) AcquireConfirmed() *ConfirmedLease {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	l.confirmedActive++
	l.mu.Unlock()
	return &ConfirmedLease{limiter: l}
}

// Release は確定応答の生成終了または取消時に1回だけ枠を解放する。
// 正常完了（succeeded=true）時は連続失敗カウントとクールダウンを早期解除する。
func (c *ConfirmedLease) Release(succeeded bool) {
	if c == nil || c.limiter == nil {
		return
	}
	c.once.Do(func() {
		l := c.limiter
		l.mu.Lock()
		if l.confirmedActive > 0 {
			l.confirmedActive--
		}
		if succeeded {
			l.consecutiveFailures = 0
			l.cooldownUntil = time.Time{}
		}
		l.mu.Unlock()
	})
}

// SpeculativeLease は投機的LLM生成の1枠を所有する解放保証付きリースである。
type SpeculativeLease struct {
	limiter *PreemptiveLimiter
	once    sync.Once
}

// TryAcquireSpeculative は確定応答優先・クールダウン・同時上限を順に検査して1枠取得する。
// 取得できない場合は固定スキップ理由（"confirmed_active" / "cooldown" / "concurrency_limit"）を返す。
func (l *PreemptiveLimiter) TryAcquireSpeculative() (*SpeculativeLease, int, string) {
	if l == nil {
		return nil, 0, "concurrency_limit"
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.confirmedActive > 0 {
		return nil, l.activeSpeculative, "confirmed_active"
	}
	now := l.now()
	if !l.cooldownUntil.IsZero() {
		if now.Before(l.cooldownUntil) {
			return nil, l.activeSpeculative, "cooldown"
		}
		// クールダウン満了後の初回取得試行で連続失敗カウンタを初期化する。
		l.cooldownUntil = time.Time{}
		l.consecutiveFailures = 0
	}
	if l.activeSpeculative >= l.maxConcurrent {
		return nil, l.activeSpeculative, "concurrency_limit"
	}
	l.activeSpeculative++
	return &SpeculativeLease{limiter: l}, l.activeSpeculative, ""
}

// PromoteToConfirmed は未完了の投機リースを同一ロック下で原子的に確定応答リースへ昇格させる。
func (s *SpeculativeLease) PromoteToConfirmed() *ConfirmedLease {
	if s == nil || s.limiter == nil {
		return nil
	}
	var promoted *ConfirmedLease
	s.once.Do(func() {
		l := s.limiter
		l.mu.Lock()
		if l.activeSpeculative > 0 {
			l.activeSpeculative--
		}
		l.confirmedActive++
		l.consecutiveFailures = 0
		l.cooldownUntil = time.Time{}
		l.mu.Unlock()
		promoted = &ConfirmedLease{limiter: l}
	})
	return promoted
}

// ReleaseAdoptedCompleted は既に生成完了済みの投機試行が採用されたときに枠を解放し、連続失敗をリセットする。
func (s *SpeculativeLease) ReleaseAdoptedCompleted() {
	if s == nil || s.limiter == nil {
		return
	}
	s.once.Do(func() {
		l := s.limiter
		l.mu.Lock()
		if l.activeSpeculative > 0 {
			l.activeSpeculative--
		}
		l.consecutiveFailures = 0
		l.cooldownUntil = time.Time{}
		l.mu.Unlock()
	})
}

// ReleaseDiscarded は投機試行の破棄・失敗・取消時に枠を解放し、必要なら連続失敗カウントを加算する。
func (s *SpeculativeLease) ReleaseDiscarded(countAsFailure bool) {
	if s == nil || s.limiter == nil {
		return
	}
	s.once.Do(func() {
		l := s.limiter
		l.mu.Lock()
		if l.activeSpeculative > 0 {
			l.activeSpeculative--
		}
		if countAsFailure {
			l.consecutiveFailures++
			if l.consecutiveFailures >= l.failureThreshold {
				l.cooldownUntil = l.now().Add(l.cooldownDuration)
			}
		}
		l.mu.Unlock()
	})
}

// Snapshot は試験・診断向けに現在の稼働枠数を返す。
func (l *PreemptiveLimiter) Snapshot() (activeSpeculative, confirmedActive int) {
	if l == nil {
		return 0, 0
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.activeSpeculative, l.confirmedActive
}
