package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

const schemaDDL = `
CREATE TABLE IF NOT EXISTS auth_users (
	user_id TEXT PRIMARY KEY,
	display_name TEXT NOT NULL,
	role TEXT NOT NULL CHECK (role IN ('admin', 'member', 'guest')),
	disabled_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_passkeys (
	credential_id BLOB PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES auth_users(user_id),
	public_key BLOB NOT NULL,
	sign_count INTEGER NOT NULL,
	transports TEXT NOT NULL,
	aaguid BLOB NOT NULL,
	backup_eligible INTEGER NOT NULL,
	backup_state INTEGER NOT NULL,
	label TEXT NOT NULL,
	created_at TEXT NOT NULL,
	last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_auth_passkeys_user_id ON auth_passkeys(user_id);

CREATE TABLE IF NOT EXISTS auth_sessions (
	session_id_hash TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES auth_users(user_id),
	expires_at TEXT NOT NULL,
	idle_expires_at TEXT NOT NULL,
	revoked_at TEXT,
	created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id ON auth_sessions(user_id);

CREATE TABLE IF NOT EXISTS auth_invites (
	token_hash TEXT PRIMARY KEY,
	kind TEXT NOT NULL CHECK (kind IN ('bootstrap', 'invite', 'recovery')),
	target_user_id TEXT REFERENCES auth_users(user_id),
	role TEXT NOT NULL CHECK (role IN ('admin', 'member', 'guest')),
	display_name_hint TEXT NOT NULL DEFAULT '',
	created_by TEXT NOT NULL DEFAULT '',
	expires_at TEXT NOT NULL,
	consumed_at TEXT,
	consumed_by TEXT,
	created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_invites_kind_expires ON auth_invites(kind, expires_at);
`

// Store はSQLite（WALモード）上の認証・ユーザー・Passkey・セッション・招待ストアを所有する。
//
// ゼロ値では使用できないためOpenStoreで初期化する。単一接続（MaxOpenConns=1）で書込み競合を防ぎ、
// 呼び出し元は終了時にCloseを呼んでファイルハンドルを解放する。
type Store struct {
	db     *sql.DB
	dbPath string
	now    func() time.Time
}

// OpenStore は指定パスのSQLiteファイルを開き、親ディレクトリ(0700)・WALモード・スキーマ・権限(0600)を初期化する。
func OpenStore(dbPath string, now func() time.Time) (*Store, error) {
	trimmed := strings.TrimSpace(dbPath)
	if trimmed == "" {
		return nil, fmt.Errorf("open auth store: %w", ErrInvalidInput)
	}
	if now == nil {
		now = time.Now
	}
	dir := filepath.Dir(trimmed)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create auth store directory: %w", err)
	}
	db, err := sql.Open("sqlite", trimmed)
	if err != nil {
		return nil, fmt.Errorf("open auth sqlite: %w", err)
	}
	// 単一プロセス内の並行書込みでSQLITE_BUSYを避けるため接続数を1に固定する。
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	store := &Store{db: db, dbPath: trimmed, now: now}
	if err := store.migrate(context.Background()); err != nil {
		_ = db.Close()
		return nil, err
	}
	if err := enforcePrivateFileMode(trimmed); err != nil {
		_ = db.Close()
		return nil, err
	}
	return store, nil
}

// Close はSQLiteデータベース接続を閉じる。
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

func (s *Store) migrate(ctx context.Context) error {
	pragmas := []string{
		"PRAGMA journal_mode = WAL;",
		"PRAGMA foreign_keys = ON;",
		"PRAGMA busy_timeout = 5000;",
	}
	for _, stmt := range pragmas {
		if _, err := s.db.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("apply sqlite pragma: %w", err)
		}
	}
	if _, err := s.db.ExecContext(ctx, schemaDDL); err != nil {
		return fmt.Errorf("migrate auth schema: %w", err)
	}
	return nil
}

func enforcePrivateFileMode(dbPath string) error {
	if err := os.Chmod(dbPath, 0o600); err != nil {
		return fmt.Errorf("chmod auth db: %w", err)
	}
	// WAL補助ファイルが存在する場合も所有者のみ読み書き可能に揃える。
	for _, suffix := range []string{"-wal", "-shm"} {
		if err := os.Chmod(dbPath+suffix, 0o600); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("chmod auth db sidecar: %w", err)
		}
	}
	return nil
}

func (s *Store) withTx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin auth tx: %w", err)
	}
	if err := fn(tx); err != nil {
		_ = tx.Rollback()
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit auth tx: %w", err)
	}
	return nil
}

func formatTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339Nano)
}

func parseTime(raw string) (time.Time, error) {
	parsed, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return time.Time{}, fmt.Errorf("parse stored timestamp: %w", err)
	}
	return parsed.UTC(), nil
}

func parseNullableTime(raw sql.NullString) (*time.Time, error) {
	if !raw.Valid || raw.String == "" {
		return nil, nil
	}
	parsed, err := parseTime(raw.String)
	if err != nil {
		return nil, err
	}
	return &parsed, nil
}

func isUniqueConstraintErr(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "UNIQUE constraint failed") || strings.Contains(msg, "PRIMARY KEY constraint failed")
}
