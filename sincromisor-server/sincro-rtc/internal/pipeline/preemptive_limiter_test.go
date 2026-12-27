package pipeline

import (
	"testing"
	"time"
)

func TestPreemptiveLimiterPriorityLimitsCooldownAndPromotion(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	limiter := NewPreemptiveLimiter(1, func() time.Time { return now })

	// 確定応答が稼働中は投機的生成をスキップする。
	confirmed := limiter.AcquireConfirmed()
	if lease, _, reason := limiter.TryAcquireSpeculative(); lease != nil || reason != "confirmed_active" {
		t.Fatalf("got lease=%v reason=%q; want nil, confirmed_active", lease, reason)
	}
	confirmed.Release(true)
	// 二重解放は安全に無視される。
	confirmed.Release(true)

	// 同時上限1に達すると2件目はconcurrency_limitでスキップされる。
	spec1, active, reason := limiter.TryAcquireSpeculative()
	if spec1 == nil || active != 1 || reason != "" {
		t.Fatalf("TryAcquireSpeculative() = (%v, %d, %q)", spec1, active, reason)
	}
	if lease2, _, reason2 := limiter.TryAcquireSpeculative(); lease2 != nil || reason2 != "concurrency_limit" {
		t.Fatalf("2nd acquire = (%v, %q); want nil, concurrency_limit", lease2, reason2)
	}

	// PromoteToConfirmed で原子的に確定枠へ昇格する。
	promoted := spec1.PromoteToConfirmed()
	if promoted == nil {
		t.Fatal("PromoteToConfirmed() returned nil")
	}
	sCount, cCount := limiter.Snapshot()
	if sCount != 0 || cCount != 1 {
		t.Fatalf("Snapshot after promote = (%d, %d); want (0, 1)", sCount, cCount)
	}
	// 昇格後の重複解放は枠を減らさない。
	spec1.ReleaseDiscarded(true)
	promoted.Release(true)

	// 連続3回の失敗・破棄で30秒クールダウンへ入る。
	for range 3 {
		lease, _, errReason := limiter.TryAcquireSpeculative()
		if lease == nil || errReason != "" {
			t.Fatalf("acquire before cooldown failed: %q", errReason)
		}
		lease.ReleaseDiscarded(true)
	}
	if lease, _, cdReason := limiter.TryAcquireSpeculative(); lease != nil || cdReason != "cooldown" {
		t.Fatalf("during cooldown = (%v, %q); want nil, cooldown", lease, cdReason)
	}

	// 30秒経過後はクールダウンが解除され再取得できる。
	now = now.Add(30 * time.Second)
	lease, _, afterReason := limiter.TryAcquireSpeculative()
	if lease == nil || afterReason != "" {
		t.Fatalf("after cooldown = (%v, %q); want acquired", lease, afterReason)
	}
	lease.ReleaseAdoptedCompleted()
	sCount, cCount = limiter.Snapshot()
	if sCount != 0 || cCount != 0 {
		t.Fatalf("final Snapshot = (%d, %d); want (0, 0)", sCount, cCount)
	}
}
