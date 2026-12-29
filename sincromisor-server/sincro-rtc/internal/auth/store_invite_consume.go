package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// ConsumeInviteParams は招待トークン消費と同時にユーザー/Passkey登録を完了する入力を表す。
// UserIDが空でない場合、WebAuthn登録チャレンジで発行した不変ユーザーIDをそのまま確定する。
type ConsumeInviteParams struct {
	RawToken    string
	UserID      string
	DisplayName string
	Passkey     Passkey
}

// PeekInvite は生トークンを消費せずに有効性（未消費・期限内・ブートストラップ条件・対象ユーザー有効性）を検証する。
func (s *Store) PeekInvite(ctx context.Context, rawToken string) (Invite, error) {
	if rawToken == "" {
		return Invite{}, ErrInviteInvalid
	}
	var invite Invite
	err := s.withTx(ctx, func(tx *sql.Tx) error {
		var err error
		invite, err = validateInviteForUseTx(ctx, tx, s.now().UTC(), rawToken)
		return err
	})
	return invite, err
}

// ConsumeInviteWithPasskey は招待トークンの消費とユーザー作成（または復旧対象へのPasskey追加）を原子的に実行する。
func (s *Store) ConsumeInviteWithPasskey(ctx context.Context, params ConsumeInviteParams) (User, Passkey, error) {
	var (
		resultUser    User
		resultPasskey Passkey
	)
	err := s.withTx(ctx, func(tx *sql.Tx) error {
		now := s.now().UTC()
		invite, err := validateInviteForUseTx(ctx, tx, now, params.RawToken)
		if err != nil {
			return err
		}

		user, err := resolveUserForInviteTx(ctx, tx, now, invite, params.UserID, params.DisplayName)
		if err != nil {
			return err
		}

		passkeyInput := params.Passkey
		passkeyInput.UserID = user.UserID
		passkey, err := insertPasskeyTx(ctx, tx, now, passkeyInput)
		if err != nil {
			return err
		}

		res, err := tx.ExecContext(
			ctx,
			`UPDATE auth_invites SET consumed_at = ?, consumed_by = ?
			 WHERE token_hash = ? AND consumed_at IS NULL`,
			formatTime(now), user.UserID, invite.TokenHash,
		)
		if err != nil {
			return fmt.Errorf("consume invite: %w", err)
		}
		rows, err := res.RowsAffected()
		if err != nil {
			return fmt.Errorf("check consumed invite rows: %w", err)
		}
		if rows == 0 {
			return ErrInviteInvalid
		}

		resultUser = user
		resultPasskey = passkey
		return nil
	})
	return resultUser, resultPasskey, err
}

func resolveUserForInviteTx(
	ctx context.Context,
	tx *sql.Tx,
	now time.Time,
	invite Invite,
	userID string,
	displayName string,
) (User, error) {
	switch invite.Kind {
	case InviteKindBootstrap:
		return createUserTx(ctx, tx, now, CreateUserParams{
			UserID:      userID,
			DisplayName: displayName,
			Role:        RoleAdmin,
		})
	case InviteKindInvite:
		return createUserTx(ctx, tx, now, CreateUserParams{
			UserID:      userID,
			DisplayName: displayName,
			Role:        invite.Role,
		})
	case InviteKindRecovery:
		user, err := getUserQuery(ctx, tx, invite.TargetUserID)
		if err != nil {
			return User{}, err
		}
		if !user.IsActive() {
			return User{}, ErrInviteInvalid
		}
		return user, nil
	default:
		return User{}, ErrInviteInvalid
	}
}

func validateInviteForUseTx(ctx context.Context, tx *sql.Tx, now time.Time, rawToken string) (Invite, error) {
	if rawToken == "" {
		return Invite{}, ErrInviteInvalid
	}
	row := tx.QueryRowContext(
		ctx,
		`SELECT token_hash, kind, target_user_id, role, display_name_hint,
		        created_by, expires_at, consumed_at, consumed_by, created_at
		 FROM auth_invites WHERE token_hash = ?`,
		HashToken(rawToken),
	)
	invite, err := scanInvite(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Invite{}, ErrInviteInvalid
	}
	if err != nil {
		return Invite{}, err
	}
	if invite.ConsumedAt != nil || !now.Before(invite.ExpiresAt) {
		return Invite{}, ErrInviteInvalid
	}
	switch invite.Kind {
	case InviteKindBootstrap:
		adminCount, err := countActiveAdminsQuery(ctx, tx)
		if err != nil {
			return Invite{}, err
		}
		if adminCount > 0 {
			return Invite{}, ErrBootstrapUnavailable
		}
	case InviteKindRecovery:
		user, err := getUserQuery(ctx, tx, invite.TargetUserID)
		if err != nil || !user.IsActive() {
			return Invite{}, ErrInviteInvalid
		}
	}
	return invite, nil
}
