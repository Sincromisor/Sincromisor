package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"time"

	"github.com/oklog/ulid/v2"
)

const tokenEntropyBytes = 32

// GenerateToken は32バイトの暗号学的乱数を生成し、URL安全なBase64文字列として返す。
// 呼び出し元はこの生トークンを構造化ログやDBへ保存せず、HashTokenのハッシュのみ永続化する。
func GenerateToken() (string, error) {
	buf := make([]byte, tokenEntropyBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate random token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// HashToken は生セッションIDまたは生招待トークンをSHA-256の16進文字列へ変換する。
func HashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// NewUserID は不変のユーザー識別子として暗号学的乱数ベースのULID文字列を生成する。
func NewUserID(now time.Time) (string, error) {
	id, err := ulid.New(ulid.Timestamp(now.UTC()), rand.Reader)
	if err != nil {
		return "", fmt.Errorf("generate user ulid: %w", err)
	}
	return id.String(), nil
}
