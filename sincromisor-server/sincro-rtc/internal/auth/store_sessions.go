package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// CreateSession はアクティブユーザー向けに32バイト乱数の新規セッションを発行する。
//
// DBへはSHA-256ハッシュのみ保存し、呼び出し元へCookie設定用の生トークンとSessionを返す。
func (s *Store) CreateSession(
	ctx context.Context,
	userID string,
	absoluteTTL time.Duration,
	idleTTL time.Duration,
) (string, Session, error) {
	if absoluteTTL <= 0 {
		absoluteTTL = DefaultSessionAbsoluteTTL
	}
	if idleTTL <= 0 {
		idleTTL = DefaultSessionIdleTTL
	}
	if idleTTL > absoluteTTL {
		idleTTL = absoluteTTL
	}

	rawToken, err := GenerateToken()
	if err != nil {
		return "", Session{}, err
	}
	hash := HashToken(rawToken)
	var created Session
	err = s.withTx(ctx, func(tx *sql.Tx) error {
		user, err := getUserQuery(ctx, tx, userID)
		if err != nil {
			return err
		}
		if !user.IsActive() {
			return ErrSessionInvalid
		}
		now := s.now().UTC()
		expiresAt := now.Add(absoluteTTL)
		idleExpiresAt := now.Add(idleTTL)
		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO auth_sessions (session_id_hash, user_id, expires_at, idle_expires_at, revoked_at, created_at)
			 VALUES (?, ?, ?, ?, NULL, ?)`,
			hash, userID, formatTime(expiresAt), formatTime(idleExpiresAt), formatTime(now),
		); err != nil {
			return fmt.Errorf("insert auth session: %w", err)
		}
		created = Session{
			SessionIDHash: hash,
			UserID:        userID,
			ExpiresAt:     expiresAt,
			IdleExpiresAt: idleExpiresAt,
			CreatedAt:     now,
		}
		return nil
	})
	if err != nil {
		return "", Session{}, err
	}
	return rawToken, created, nil
}

// ValidateSession は生セッションIDをハッシュ照合し、失効・期限切れ・無効化ユーザーを除外して返す。
//
// slideIdleTTLが正の場合、絶対期限を超えない範囲でアイドル有効期限を延長する。
func (s *Store) ValidateSession(ctx context.Context, rawToken string, slideIdleTTL time.Duration) (Session, User, error) {
	if rawToken == "" {
		return Session{}, User{}, ErrSessionInvalid
	}
	hash := HashToken(rawToken)
	now := s.now().UTC()

	var (
		session Session
		user    User
	)
	err := s.withTx(ctx, func(tx *sql.Tx) error {
		row := tx.QueryRowContext(
			ctx,
			`SELECT s.session_id_hash, s.user_id, s.expires_at, s.idle_expires_at, s.revoked_at, s.created_at,
			        u.user_id, u.display_name, u.role, u.disabled_at, u.created_at, u.updated_at
			 FROM auth_sessions s
			 JOIN auth_users u ON u.user_id = s.user_id
			 WHERE s.session_id_hash = ?`,
			hash,
		)
		var (
			expRaw, idleRaw, createdRaw string
			revokedRaw                  sql.NullString
			roleStr                     string
			uDisabledRaw                sql.NullString
			uCreatedRaw, uUpdatedRaw    string
		)
		err := row.Scan(
			&session.SessionIDHash, &session.UserID, &expRaw, &idleRaw, &revokedRaw, &createdRaw,
			&user.UserID, &user.DisplayName, &roleStr, &uDisabledRaw, &uCreatedRaw, &uUpdatedRaw,
		)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrSessionInvalid
		}
		if err != nil {
			return fmt.Errorf("lookup auth session: %w", err)
		}
		if session.ExpiresAt, err = parseTime(expRaw); err != nil {
			return err
		}
		if session.IdleExpiresAt, err = parseTime(idleRaw); err != nil {
			return err
		}
		if session.RevokedAt, err = parseNullableTime(revokedRaw); err != nil {
			return err
		}
		if session.CreatedAt, err = parseTime(createdRaw); err != nil {
			return err
		}
		user.Role = Role(roleStr)
		if user.DisabledAt, err = parseNullableTime(uDisabledRaw); err != nil {
			return err
		}
		if user.CreatedAt, err = parseTime(uCreatedRaw); err != nil {
			return err
		}
		if user.UpdatedAt, err = parseTime(uUpdatedRaw); err != nil {
			return err
		}

		if session.RevokedAt != nil || !user.IsActive() {
			return ErrSessionInvalid
		}
		if !now.Before(session.ExpiresAt) || !now.Before(session.IdleExpiresAt) {
			return ErrSessionInvalid
		}

		if slideIdleTTL > 0 {
			nextIdle := now.Add(slideIdleTTL)
			if nextIdle.After(session.ExpiresAt) {
				nextIdle = session.ExpiresAt
			}
			if nextIdle.After(session.IdleExpiresAt) {
				if _, err := tx.ExecContext(
					ctx,
					`UPDATE auth_sessions SET idle_expires_at = ? WHERE session_id_hash = ?`,
					formatTime(nextIdle), hash,
				); err != nil {
					return fmt.Errorf("slide session idle expiry: %w", err)
				}
				session.IdleExpiresAt = nextIdle
			}
		}
		return nil
	})
	if err != nil {
		return Session{}, User{}, err
	}
	return session, user, nil
}

// RevokeSession は生セッションIDに対応する単一セッションを失効する。
func (s *Store) RevokeSession(ctx context.Context, rawToken string) error {
	if rawToken == "" {
		return nil
	}
	_, err := s.db.ExecContext(
		ctx,
		`UPDATE auth_sessions SET revoked_at = ? WHERE session_id_hash = ? AND revoked_at IS NULL`,
		formatTime(s.now().UTC()), HashToken(rawToken),
	)
	if err != nil {
		return fmt.Errorf("revoke auth session: %w", err)
	}
	return nil
}

// RevokeUserSessions は指定ユーザーの全アクティブセッションを一括失効する。
func (s *Store) RevokeUserSessions(ctx context.Context, userID string) error {
	_, err := s.db.ExecContext(
		ctx,
		`UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
		formatTime(s.now().UTC()), userID,
	)
	if err != nil {
		return fmt.Errorf("revoke user sessions: %w", err)
	}
	return nil
}

// RevokeUserSessionsWithCount は既存ユーザーの存在を確認したうえで有効セッションを一括失効し、失効件数を返す。
func (s *Store) RevokeUserSessionsWithCount(ctx context.Context, userID string) (int64, error) {
	if err := ValidateUserID(userID); err != nil {
		return 0, err
	}
	var count int64
	err := s.withTx(ctx, func(tx *sql.Tx) error {
		if _, err := getUserQuery(ctx, tx, userID); err != nil {
			return err
		}
		res, err := tx.ExecContext(
			ctx,
			`UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
			formatTime(s.now().UTC()), userID,
		)
		if err != nil {
			return fmt.Errorf("revoke user sessions: %w", err)
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return fmt.Errorf("count revoked user sessions: %w", err)
		}
		count = affected
		return nil
	})
	return count, err
}

// DeleteExpiredSessions は絶対期限切れまたはアイドル期限切れのセッションを削除する。
func (s *Store) DeleteExpiredSessions(ctx context.Context) (int64, error) {
	nowStr := formatTime(s.now().UTC())
	res, err := s.db.ExecContext(
		ctx,
		`DELETE FROM auth_sessions WHERE expires_at <= ? OR idle_expires_at <= ?`,
		nowStr, nowStr,
	)
	if err != nil {
		return 0, fmt.Errorf("delete expired sessions: %w", err)
	}
	return res.RowsAffected()
}
