package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// CreateUserParams は新規ユーザー作成時の入力を表す。UserIDが空ならULIDを自動採番する。
type CreateUserParams struct {
	UserID      string
	DisplayName string
	Role        Role
}

// UpdateUserParams はユーザー更新時の変更項目を表す。nilの項目は既存値を維持する。
type UpdateUserParams struct {
	DisplayName *string
	Role        *Role
	Disabled    *bool
}

// CreateUser はユーザーをauth_usersへ新規作成する。
func (s *Store) CreateUser(ctx context.Context, params CreateUserParams) (User, error) {
	var created User
	err := s.withTx(ctx, func(tx *sql.Tx) error {
		user, err := createUserTx(ctx, tx, s.now().UTC(), params)
		if err != nil {
			return err
		}
		created = user
		return nil
	})
	return created, err
}

func createUserTx(ctx context.Context, tx *sql.Tx, now time.Time, params CreateUserParams) (User, error) {
	if err := ValidateRole(params.Role); err != nil {
		return User{}, err
	}
	displayName, err := NormalizeDisplayName(params.DisplayName)
	if err != nil {
		return User{}, err
	}
	userID := params.UserID
	if userID == "" {
		userID, err = NewUserID(now)
		if err != nil {
			return User{}, err
		}
	} else if err := ValidateUserID(userID); err != nil {
		return User{}, err
	}
	nowStr := formatTime(now)
	_, err = tx.ExecContext(
		ctx,
		`INSERT INTO auth_users (user_id, display_name, role, disabled_at, created_at, updated_at)
		 VALUES (?, ?, ?, NULL, ?, ?)`,
		userID, displayName, string(params.Role), nowStr, nowStr,
	)
	if err != nil {
		if isUniqueConstraintErr(err) {
			return User{}, ErrConflict
		}
		return User{}, fmt.Errorf("insert auth user: %w", err)
	}
	return User{
		UserID:      userID,
		DisplayName: displayName,
		Role:        params.Role,
		CreatedAt:   now,
		UpdatedAt:   now,
	}, nil
}

// GetUser はuser_idでユーザーを1件取得する。見つからない場合はErrNotFoundを返す。
func (s *Store) GetUser(ctx context.Context, userID string) (User, error) {
	return getUserQuery(ctx, s.db, userID)
}

type queryRower interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func getUserQuery(ctx context.Context, q queryRower, userID string) (User, error) {
	row := q.QueryRowContext(
		ctx,
		`SELECT user_id, display_name, role, disabled_at, created_at, updated_at
		 FROM auth_users WHERE user_id = ?`,
		userID,
	)
	user, err := scanUser(row)
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, ErrNotFound
	}
	return user, err
}

// ListUsers は全ユーザーを作成日時昇順で返す。
func (s *Store) ListUsers(ctx context.Context) ([]User, error) {
	rows, err := s.db.QueryContext(
		ctx,
		`SELECT user_id, display_name, role, disabled_at, created_at, updated_at
		 FROM auth_users ORDER BY created_at ASC, user_id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list auth users: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var users []User
	for rows.Next() {
		user, scanErr := scanUser(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		users = append(users, user)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate auth users: %w", err)
	}
	return users, nil
}

// CountActiveAdmins は無効化されていないadminロールの人数を返す。
func (s *Store) CountActiveAdmins(ctx context.Context) (int, error) {
	return countActiveAdminsQuery(ctx, s.db)
}

func countActiveAdminsQuery(ctx context.Context, q queryRower) (int, error) {
	var count int
	err := q.QueryRowContext(
		ctx,
		`SELECT COUNT(*) FROM auth_users WHERE role = ? AND disabled_at IS NULL`,
		string(RoleAdmin),
	).Scan(&count)
	if err != nil {
		return 0, fmt.Errorf("count active admins: %w", err)
	}
	return count, nil
}

// UpdateUser はユーザーの表示名・ロール・有効状態を原子的に更新する。
//
// 最後のアクティブadminの降格・無効化はErrLastAdminで拒否する。
// ロール変更またはアカウント無効化が発生した場合は、対象ユーザーの有効セッションを同一トランザクションで一括失効する。
func (s *Store) UpdateUser(ctx context.Context, userID string, params UpdateUserParams) (User, error) {
	var updated User
	err := s.withTx(ctx, func(tx *sql.Tx) error {
		current, err := getUserQuery(ctx, tx, userID)
		if err != nil {
			return err
		}
		now := s.now().UTC()
		next, err := applyUserUpdate(current, params, now)
		if err != nil {
			return err
		}
		// 最後のアクティブadminを失う変更（降格または無効化）をロックアウト防止のため拒否する。
		if current.Role == RoleAdmin && current.IsActive() && !(next.Role == RoleAdmin && next.IsActive()) {
			adminCount, countErr := countActiveAdminsQuery(ctx, tx)
			if countErr != nil {
				return countErr
			}
			if adminCount <= 1 {
				return ErrLastAdmin
			}
		}
		next.UpdatedAt = now
		var disabledVal any
		if next.DisabledAt != nil {
			disabledVal = formatTime(*next.DisabledAt)
		}
		if _, err := tx.ExecContext(
			ctx,
			`UPDATE auth_users SET display_name = ?, role = ?, disabled_at = ?, updated_at = ?
			 WHERE user_id = ?`,
			next.DisplayName, string(next.Role), disabledVal, formatTime(next.UpdatedAt), userID,
		); err != nil {
			return fmt.Errorf("update auth user: %w", err)
		}
		if current.Role != next.Role || (current.IsActive() && !next.IsActive()) {
			if _, err := tx.ExecContext(
				ctx,
				`UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
				formatTime(now), userID,
			); err != nil {
				return fmt.Errorf("revoke sessions after user update: %w", err)
			}
		}
		updated = next
		return nil
	})
	return updated, err
}

func applyUserUpdate(current User, params UpdateUserParams, now time.Time) (User, error) {
	next := current
	if params.DisplayName != nil {
		name, err := NormalizeDisplayName(*params.DisplayName)
		if err != nil {
			return User{}, err
		}
		next.DisplayName = name
	}
	if params.Role != nil {
		if err := ValidateRole(*params.Role); err != nil {
			return User{}, err
		}
		next.Role = *params.Role
	}
	if params.Disabled != nil {
		if *params.Disabled {
			if next.DisabledAt == nil {
				disabledAt := now
				next.DisabledAt = &disabledAt
			}
		} else {
			next.DisabledAt = nil
		}
	}
	return next, nil
}

type scanner interface {
	Scan(dest ...any) error
}

func scanUser(row scanner) (User, error) {
	var (
		user        User
		roleStr     string
		disabledRaw sql.NullString
		createdRaw  string
		updatedRaw  string
	)
	if err := row.Scan(&user.UserID, &user.DisplayName, &roleStr, &disabledRaw, &createdRaw, &updatedRaw); err != nil {
		return User{}, err
	}
	user.Role = Role(roleStr)
	var err error
	if user.DisabledAt, err = parseNullableTime(disabledRaw); err != nil {
		return User{}, err
	}
	if user.CreatedAt, err = parseTime(createdRaw); err != nil {
		return User{}, err
	}
	if user.UpdatedAt, err = parseTime(updatedRaw); err != nil {
		return User{}, err
	}
	return user, nil
}
