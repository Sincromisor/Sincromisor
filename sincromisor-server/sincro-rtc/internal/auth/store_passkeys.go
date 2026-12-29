package auth

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// AddPasskey はアクティブなユーザーへPasskey資格情報を追加する。
func (s *Store) AddPasskey(ctx context.Context, passkey Passkey) (Passkey, error) {
	var created Passkey
	err := s.withTx(ctx, func(tx *sql.Tx) error {
		user, err := getUserQuery(ctx, tx, passkey.UserID)
		if err != nil {
			return err
		}
		if !user.IsActive() {
			return ErrInvalidInput
		}
		inserted, err := insertPasskeyTx(ctx, tx, s.now().UTC(), passkey)
		if err != nil {
			return err
		}
		created = inserted
		return nil
	})
	return created, err
}

func insertPasskeyTx(ctx context.Context, tx *sql.Tx, now time.Time, passkey Passkey) (Passkey, error) {
	if len(passkey.CredentialID) == 0 || len(passkey.PublicKey) == 0 {
		return Passkey{}, ErrInvalidInput
	}
	label, err := NormalizeLabel(passkey.Label)
	if err != nil {
		return Passkey{}, err
	}
	transports := passkey.Transports
	if transports == nil {
		transports = []string{}
	}
	transportsJSON, err := json.Marshal(transports)
	if err != nil {
		return Passkey{}, fmt.Errorf("marshal passkey transports: %w", err)
	}
	aaguid := passkey.AAGUID
	if aaguid == nil {
		aaguid = []byte{}
	}
	createdAt := now
	if !passkey.CreatedAt.IsZero() {
		createdAt = passkey.CreatedAt.UTC()
	}
	_, err = tx.ExecContext(
		ctx,
		`INSERT INTO auth_passkeys (
			credential_id, user_id, public_key, sign_count, transports,
			aaguid, backup_eligible, backup_state, label, created_at, last_used_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
		passkey.CredentialID, passkey.UserID, passkey.PublicKey, passkey.SignCount, string(transportsJSON),
		aaguid, boolToInt(passkey.BackupEligible), boolToInt(passkey.BackupState), label, formatTime(createdAt),
	)
	if err != nil {
		if isUniqueConstraintErr(err) {
			return Passkey{}, ErrConflict
		}
		return Passkey{}, fmt.Errorf("insert auth passkey: %w", err)
	}
	result := passkey
	result.Label = label
	result.Transports = transports
	result.AAGUID = aaguid
	result.CreatedAt = createdAt
	result.LastUsedAt = nil
	return result, nil
}

// GetPasskey はcredential_idでPasskeyを1件取得する。
func (s *Store) GetPasskey(ctx context.Context, credentialID []byte) (Passkey, error) {
	row := s.db.QueryRowContext(
		ctx,
		`SELECT credential_id, user_id, public_key, sign_count, transports,
		        aaguid, backup_eligible, backup_state, label, created_at, last_used_at
		 FROM auth_passkeys WHERE credential_id = ?`,
		credentialID,
	)
	passkey, err := scanPasskey(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Passkey{}, ErrNotFound
	}
	return passkey, err
}

// ListPasskeysByUser は指定ユーザーの登録済みPasskey一覧を作成日時昇順で返す。
func (s *Store) ListPasskeysByUser(ctx context.Context, userID string) ([]Passkey, error) {
	rows, err := s.db.QueryContext(
		ctx,
		`SELECT credential_id, user_id, public_key, sign_count, transports,
		        aaguid, backup_eligible, backup_state, label, created_at, last_used_at
		 FROM auth_passkeys WHERE user_id = ? ORDER BY created_at ASC`,
		userID,
	)
	if err != nil {
		return nil, fmt.Errorf("list auth passkeys: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var list []Passkey
	for rows.Next() {
		item, scanErr := scanPasskey(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		list = append(list, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate auth passkeys: %w", err)
	}
	return list, nil
}

// UpdatePasskeyUsage はサインイン成功後の署名カウンタ・バックアップフラグ・最終利用日時を更新する。
func (s *Store) UpdatePasskeyUsage(
	ctx context.Context,
	credentialID []byte,
	signCount uint32,
	backupEligible bool,
	backupState bool,
) error {
	res, err := s.db.ExecContext(
		ctx,
		`UPDATE auth_passkeys
		 SET sign_count = ?, backup_eligible = ?, backup_state = ?, last_used_at = ?
		 WHERE credential_id = ?`,
		signCount, boolToInt(backupEligible), boolToInt(backupState), formatTime(s.now().UTC()), credentialID,
	)
	if err != nil {
		return fmt.Errorf("update passkey usage: %w", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("check updated passkey rows: %w", err)
	}
	if rows == 0 {
		return ErrNotFound
	}
	return nil
}

// DeletePasskey は指定ユーザーのPasskeyを削除する。最後の1本を削除する操作はErrLastPasskeyで拒否する。
func (s *Store) DeletePasskey(ctx context.Context, userID string, credentialID []byte) error {
	return s.deletePasskeyTx(ctx, userID, credentialID, false, "")
}

// DeletePasskeyAndRevokeSessions は指定ユーザーのPasskeyを削除し、同一トランザクションでセッションを失効する。
//
// keepSessionRawTokenが空の場合は対象ユーザーの全アクティブセッションを失効する（管理者失効用）。
// 空でない場合は該当トークンに対応する現在セッションを除いた他セッションを一括失効する（本人削除用）。
func (s *Store) DeletePasskeyAndRevokeSessions(
	ctx context.Context,
	userID string,
	credentialID []byte,
	keepSessionRawToken string,
) error {
	return s.deletePasskeyTx(ctx, userID, credentialID, true, keepSessionRawToken)
}

func (s *Store) deletePasskeyTx(
	ctx context.Context,
	userID string,
	credentialID []byte,
	revokeSessions bool,
	keepSessionRawToken string,
) error {
	return s.withTx(ctx, func(tx *sql.Tx) error {
		var owner string
		err := tx.QueryRowContext(
			ctx,
			`SELECT user_id FROM auth_passkeys WHERE credential_id = ? AND user_id = ?`,
			credentialID, userID,
		).Scan(&owner)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("lookup passkey for delete: %w", err)
		}

		var count int
		if err := tx.QueryRowContext(
			ctx,
			`SELECT COUNT(*) FROM auth_passkeys WHERE user_id = ?`,
			userID,
		).Scan(&count); err != nil {
			return fmt.Errorf("count user passkeys: %w", err)
		}
		if count <= 1 {
			return ErrLastPasskey
		}
		if _, err := tx.ExecContext(
			ctx,
			`DELETE FROM auth_passkeys WHERE credential_id = ? AND user_id = ?`,
			credentialID, userID,
		); err != nil {
			return fmt.Errorf("delete passkey: %w", err)
		}
		if revokeSessions {
			nowStr := formatTime(s.now().UTC())
			if keepSessionRawToken == "" {
				if _, err := tx.ExecContext(
					ctx,
					`UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
					nowStr, userID,
				); err != nil {
					return fmt.Errorf("revoke all sessions after passkey delete: %w", err)
				}
			} else {
				if _, err := tx.ExecContext(
					ctx,
					`UPDATE auth_sessions SET revoked_at = ?
					 WHERE user_id = ? AND revoked_at IS NULL AND session_id_hash != ?`,
					nowStr, userID, HashToken(keepSessionRawToken),
				); err != nil {
					return fmt.Errorf("revoke other sessions after passkey delete: %w", err)
				}
			}
		}
		return nil
	})
}

func scanPasskey(row scanner) (Passkey, error) {
	var (
		passkey        Passkey
		transportsJSON string
		backupEligible int
		backupState    int
		createdRaw     string
		lastUsedRaw    sql.NullString
	)
	if err := row.Scan(
		&passkey.CredentialID, &passkey.UserID, &passkey.PublicKey, &passkey.SignCount, &transportsJSON,
		&passkey.AAGUID, &backupEligible, &backupState, &passkey.Label, &createdRaw, &lastUsedRaw,
	); err != nil {
		return Passkey{}, err
	}
	if err := json.Unmarshal([]byte(transportsJSON), &passkey.Transports); err != nil {
		return Passkey{}, fmt.Errorf("unmarshal passkey transports: %w", err)
	}
	passkey.BackupEligible = backupEligible != 0
	passkey.BackupState = backupState != 0
	var err error
	if passkey.CreatedAt, err = parseTime(createdRaw); err != nil {
		return Passkey{}, err
	}
	if passkey.LastUsedAt, err = parseNullableTime(lastUsedRaw); err != nil {
		return Passkey{}, err
	}
	return passkey, nil
}

func boolToInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
