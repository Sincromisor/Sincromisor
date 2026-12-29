package auth

import (
	"context"
	"io"
	"log/slog"
	"time"
)

// DefaultSessionSweepInterval は期限切れセッションを定期削除する既定間隔である。
const DefaultSessionSweepInterval = 1 * time.Hour

// SessionSweeper は認証ストア上の期限切れセッションを定期削除するバックグラウンド掃除役である。
//
// ctxのキャンセルで直ちに終了し、呼び出し元はストアを閉じる前にWaitで完了を待機する。
type SessionSweeper struct {
	done chan struct{}
}

// StartSessionSweeper はctx終了までintervalごとにDeleteExpiredSessionsを実行する。
//
// storeまたはctxがnilの場合はバックグラウンドgoroutineを起動せず即座に完了済みのハンドルを返す。
func StartSessionSweeper(
	ctx context.Context,
	store *Store,
	interval time.Duration,
	logger *slog.Logger,
) *SessionSweeper {
	sweeper := &SessionSweeper{done: make(chan struct{})}
	if store == nil || ctx == nil {
		close(sweeper.done)
		return sweeper
	}
	if interval <= 0 {
		interval = DefaultSessionSweepInterval
	}
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	go func() {
		defer close(sweeper.done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				sweepCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
				deleted, err := store.DeleteExpiredSessions(sweepCtx)
				cancel()
				if err != nil {
					if ctx.Err() != nil {
						return
					}
					logger.Warn("expired auth session cleanup failed", "event", "auth_event", "action", "session_cleanup", "outcome", "failed")
					continue
				}
				if deleted > 0 {
					logger.Info("expired auth sessions cleaned", "event", "auth_event", "action", "session_cleanup", "outcome", "success", "count", deleted)
				}
			}
		}
	}()
	return sweeper
}

// Wait はバックグラウンドのセッション清掃goroutineが終了するまで待機する。
func (s *SessionSweeper) Wait() {
	if s == nil {
		return
	}
	<-s.done
}
