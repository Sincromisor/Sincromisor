package auth

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// CreateInviteParams は管理者による新規メンバー招待の作成入力を表す。
type CreateInviteParams struct {
	Role            Role
	DisplayNameHint string
	CreatedBy       string
	TTL             time.Duration
}

// CreateBootstrapInvite はアクティブadminが0件のときだけ初回管理者登録トークンを発行する。
func (s *Store) CreateBootstrapInvite(ctx context.Context, ttl time.Duration) (string, Invite, error) {
	if ttl <= 0 {
		ttl = DefaultBootstrapTTL
	}
	rawToken, err := GenerateToken()
	if err != nil {
		return "", Invite{}, err
	}
	var created Invite
	err = s.withTx(ctx, func(tx *sql.Tx) error {
		adminCount, err := countActiveAdminsQuery(ctx, tx)
		if err != nil {
			return err
		}
		if adminCount > 0 {
			return ErrBootstrapUnavailable
		}
		now := s.now().UTC()
		invite := Invite{
			TokenHash: HashToken(rawToken),
			Kind:      InviteKindBootstrap,
			Role:      RoleAdmin,
			CreatedBy: "cli",
			ExpiresAt: now.Add(ttl),
			CreatedAt: now,
		}
		if err := insertInviteTx(ctx, tx, invite); err != nil {
			return err
		}
		created = invite
		return nil
	})
	if err != nil {
		return "", Invite{}, err
	}
	return rawToken, created, nil
}

// CreateInvite は新規家族・仲間向けのワンタイム招待トークンを発行する。
func (s *Store) CreateInvite(ctx context.Context, params CreateInviteParams) (string, Invite, error) {
	if err := ValidateRole(params.Role); err != nil {
		return "", Invite{}, err
	}
	hint, err := NormalizeLabel(params.DisplayNameHint)
	if err != nil {
		return "", Invite{}, err
	}
	ttl := params.TTL
	if ttl <= 0 {
		ttl = DefaultInviteTTL
	}
	rawToken, err := GenerateToken()
	if err != nil {
		return "", Invite{}, err
	}
	var created Invite
	err = s.withTx(ctx, func(tx *sql.Tx) error {
		now := s.now().UTC()
		invite := Invite{
			TokenHash:       HashToken(rawToken),
			Kind:            InviteKindInvite,
			Role:            params.Role,
			DisplayNameHint: hint,
			CreatedBy:       params.CreatedBy,
			ExpiresAt:       now.Add(ttl),
			CreatedAt:       now,
		}
		if err := insertInviteTx(ctx, tx, invite); err != nil {
			return err
		}
		created = invite
		return nil
	})
	if err != nil {
		return "", Invite{}, err
	}
	return rawToken, created, nil
}

// CreateRecoveryInvite は既存アクティブユーザーの端末復旧用ワンタイムトークンを発行する。
func (s *Store) CreateRecoveryInvite(
	ctx context.Context,
	targetUserID string,
	createdBy string,
	ttl time.Duration,
) (string, Invite, error) {
	if err := ValidateUserID(targetUserID); err != nil {
		return "", Invite{}, err
	}
	if ttl <= 0 {
		ttl = DefaultRecoveryTTL
	}
	rawToken, err := GenerateToken()
	if err != nil {
		return "", Invite{}, err
	}
	var created Invite
	err = s.withTx(ctx, func(tx *sql.Tx) error {
		user, err := getUserQuery(ctx, tx, targetUserID)
		if err != nil {
			return err
		}
		if !user.IsActive() {
			return ErrInvalidInput
		}
		now := s.now().UTC()
		invite := Invite{
			TokenHash:       HashToken(rawToken),
			Kind:            InviteKindRecovery,
			TargetUserID:    user.UserID,
			Role:            user.Role,
			DisplayNameHint: user.DisplayName,
			CreatedBy:       createdBy,
			ExpiresAt:       now.Add(ttl),
			CreatedAt:       now,
		}
		if err := insertInviteTx(ctx, tx, invite); err != nil {
			return err
		}
		created = invite
		return nil
	})
	if err != nil {
		return "", Invite{}, err
	}
	return rawToken, created, nil
}

// ListActiveInvites は未消費かつ有効期限内の招待メタデータ一覧を作成日時降順で返す。
func (s *Store) ListActiveInvites(ctx context.Context) ([]Invite, error) {
	rows, err := s.db.QueryContext(
		ctx,
		`SELECT token_hash, kind, target_user_id, role, display_name_hint,
		        created_by, expires_at, consumed_at, consumed_by, created_at
		 FROM auth_invites
		 WHERE consumed_at IS NULL AND expires_at > ?
		 ORDER BY created_at DESC`,
		formatTime(s.now().UTC()),
	)
	if err != nil {
		return nil, fmt.Errorf("list active invites: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var invites []Invite
	for rows.Next() {
		item, scanErr := scanInvite(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		invites = append(invites, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate active invites: %w", err)
	}
	return invites, nil
}

// RevokeInvite は未消費の招待をtoken_hash指定で削除する。
func (s *Store) RevokeInvite(ctx context.Context, tokenHash string) error {
	res, err := s.db.ExecContext(
		ctx,
		`DELETE FROM auth_invites WHERE token_hash = ? AND consumed_at IS NULL`,
		tokenHash,
	)
	if err != nil {
		return fmt.Errorf("revoke invite: %w", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("check revoked invite rows: %w", err)
	}
	if rows == 0 {
		return ErrNotFound
	}
	return nil
}

func insertInviteTx(ctx context.Context, tx *sql.Tx, invite Invite) error {
	var targetUser any
	if invite.TargetUserID != "" {
		targetUser = invite.TargetUserID
	}
	_, err := tx.ExecContext(
		ctx,
		`INSERT INTO auth_invites (
			token_hash, kind, target_user_id, role, display_name_hint,
			created_by, expires_at, consumed_at, consumed_by, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
		invite.TokenHash, string(invite.Kind), targetUser, string(invite.Role), invite.DisplayNameHint,
		invite.CreatedBy, formatTime(invite.ExpiresAt), formatTime(invite.CreatedAt),
	)
	if err != nil {
		return fmt.Errorf("insert auth invite: %w", err)
	}
	return nil
}

func scanInvite(row scanner) (Invite, error) {
	var (
		invite      Invite
		kindStr     string
		targetUser  sql.NullString
		roleStr     string
		expiresRaw  string
		consumedRaw sql.NullString
		consumedBy  sql.NullString
		createdRaw  string
	)
	if err := row.Scan(
		&invite.TokenHash, &kindStr, &targetUser, &roleStr, &invite.DisplayNameHint,
		&invite.CreatedBy, &expiresRaw, &consumedRaw, &consumedBy, &createdRaw,
	); err != nil {
		return Invite{}, err
	}
	invite.Kind = InviteKind(kindStr)
	invite.TargetUserID = targetUser.String
	invite.Role = Role(roleStr)
	invite.ConsumedBy = consumedBy.String
	var err error
	if invite.ExpiresAt, err = parseTime(expiresRaw); err != nil {
		return Invite{}, err
	}
	if invite.ConsumedAt, err = parseNullableTime(consumedRaw); err != nil {
		return Invite{}, err
	}
	if invite.CreatedAt, err = parseTime(createdRaw); err != nil {
		return Invite{}, err
	}
	return invite, nil
}
