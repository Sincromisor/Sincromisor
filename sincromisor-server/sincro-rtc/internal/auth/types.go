// Package auth はsincro-rtcのPasskey認証・ユーザー・セッション・招待の永続化とCLI運用を提供する。
package auth

import (
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Role は認証済み利用者の権限ロールを表す。
// agent-serverのX-Sincro-Speaker-Role契約と同じ固定語彙を用いる。
type Role string

const (
	// RoleAdmin は全機能・メンバー管理・家族記憶メンテナンスを許可する管理者ロールである。
	RoleAdmin Role = "admin"
	// RoleMember は通常会話と自分の家族記憶更新を許可するメンバーロールである。
	RoleMember Role = "member"
	// RoleGuest は会話と共有記憶参照のみ許可し、記憶書き込みを禁止するゲストロールである。
	RoleGuest Role = "guest"
)

// InviteKind はワンタイム登録トークンの種別を表す。
type InviteKind string

const (
	// InviteKindBootstrap はアクティブ管理者が0件の初期状態でのみ使う初回管理者登録トークンである。
	InviteKindBootstrap InviteKind = "bootstrap"
	// InviteKindInvite は管理者が家族・仲間を新規登録するために発行する招待トークンである。
	InviteKindInvite InviteKind = "invite"
	// InviteKindRecovery は既存ユーザーの別端末・紛失端末復旧に使う追加Passkey登録トークンである。
	InviteKindRecovery InviteKind = "recovery"
)

const (
	// DefaultSessionAbsoluteTTL はセッションの絶対有効期限の既定値（30日）である。
	DefaultSessionAbsoluteTTL = 30 * 24 * time.Hour
	// DefaultSessionIdleTTL はセッションのアイドル有効期限の既定値（7日）である。
	DefaultSessionIdleTTL = 7 * 24 * time.Hour
	// DefaultBootstrapTTL は初回管理者ブートストラップトークンの既定有効期限（15分）である。
	DefaultBootstrapTTL = 15 * time.Minute
	// DefaultInviteTTL は家族招待トークンの既定有効期限（24時間）である。
	DefaultInviteTTL = 24 * time.Hour
	// DefaultRecoveryTTL は端末復旧トークンの既定有効期限（15分）である。
	DefaultRecoveryTTL = 15 * time.Minute

	maxUserIDLen      = 64
	maxDisplayNameLen = 64
	maxLabelLen       = 64
)

var (
	// ErrNotFound は対象ユーザー・Passkey・招待が存在しないことを表す。
	ErrNotFound = errors.New("auth record not found")
	// ErrLastAdmin は最後のアクティブ管理者を降格または無効化しようとした不変条件違反を表す。
	ErrLastAdmin = errors.New("cannot demote or disable the last active admin")
	// ErrLastPasskey はユーザーの最後の有効Passkeyを削除しようとした不変条件違反を表す。
	ErrLastPasskey = errors.New("cannot delete the last active passkey")
	// ErrBootstrapUnavailable は既にアクティブ管理者が存在するためブートストラップを実行できないことを表す。
	ErrBootstrapUnavailable = errors.New("bootstrap is unavailable when an active admin already exists")
	// ErrInviteInvalid は招待トークンが不在・期限切れ・消費済み・種別不整合であることを表す。
	ErrInviteInvalid = errors.New("invite token is invalid or expired")
	// ErrSessionInvalid はセッションが不在・失効済み・期限切れ・無効ユーザーに紐づくことを表す。
	ErrSessionInvalid = errors.New("session is invalid or expired")
	// ErrConflict は一意制約違反など既存レコードとの競合を表す。
	ErrConflict = errors.New("auth record conflict")
	// ErrInvalidInput はロール・ユーザーID・表示名などの入力検証エラーを表す。
	ErrInvalidInput = errors.New("invalid auth input")
)

// User はauth_usersテーブルの1レコードを表す。削除せずDisabledAtで無効化し履歴と記憶紐付けを保全する。
type User struct {
	UserID      string
	DisplayName string
	Role        Role
	DisabledAt  *time.Time
	CreatedAt   time.Time
	UpdatedAt   time.Time
}

// IsActive はユーザーが無効化されていないかを返す。
func (u User) IsActive() bool {
	return u.DisabledAt == nil
}

// Passkey はauth_passkeysテーブルの1レコード（WebAuthn資格情報）を表す。
type Passkey struct {
	CredentialID   []byte
	UserID         string
	PublicKey      []byte
	SignCount      uint32
	Transports     []string
	AAGUID         []byte
	BackupEligible bool
	BackupState    bool
	Label          string
	CreatedAt      time.Time
	LastUsedAt     *time.Time
}

// Session はauth_sessionsテーブルの1レコードを表す。生トークンは保持せずSHA-256ハッシュのみを格納する。
type Session struct {
	SessionIDHash string
	UserID        string
	ExpiresAt     time.Time
	IdleExpiresAt time.Time
	RevokedAt     *time.Time
	CreatedAt     time.Time
}

// Invite はauth_invitesテーブルの1レコードを表す。生トークンは保持せずSHA-256ハッシュのみを格納する。
type Invite struct {
	TokenHash       string
	Kind            InviteKind
	TargetUserID    string
	Role            Role
	DisplayNameHint string
	CreatedBy       string
	ExpiresAt       time.Time
	ConsumedAt      *time.Time
	ConsumedBy      string
	CreatedAt       time.Time
}

// ValidateRole はロールが固定語彙（admin/member/guest）に属するかを検証する。
func ValidateRole(role Role) error {
	switch role {
	case RoleAdmin, RoleMember, RoleGuest:
		return nil
	default:
		return ErrInvalidInput
	}
}

// ValidateUserID はユーザーIDがagent-server互換の形式（^[A-Za-z0-9:_-]{1,64}$）を満たすかを検証する。
func ValidateUserID(userID string) error {
	if len(userID) == 0 || len(userID) > maxUserIDLen {
		return ErrInvalidInput
	}
	for i := 0; i < len(userID); i++ {
		c := userID[i]
		isAlpha := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
		isDigit := c >= '0' && c <= '9'
		isAllowedSym := c == ':' || c == '_' || c == '-'
		if !isAlpha && !isDigit && !isAllowedSym {
			return ErrInvalidInput
		}
	}
	return nil
}

// NormalizeDisplayName は表示名の前後空白を除去し、文字数上限と制御文字禁止を検証する。
func NormalizeDisplayName(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || utf8.RuneCountInString(trimmed) > maxDisplayNameLen {
		return "", ErrInvalidInput
	}
	for _, r := range trimmed {
		if unicode.IsControl(r) {
			return "", ErrInvalidInput
		}
	}
	return trimmed, nil
}

// NormalizeLabel はPasskeyやヒント用の任意ラベルを正規化する。空文字は許容する。
func NormalizeLabel(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if utf8.RuneCountInString(trimmed) > maxLabelLen {
		return "", ErrInvalidInput
	}
	for _, r := range trimmed {
		if unicode.IsControl(r) {
			return "", ErrInvalidInput
		}
	}
	return trimmed, nil
}
