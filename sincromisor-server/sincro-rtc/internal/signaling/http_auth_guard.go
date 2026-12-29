package signaling

import (
	"net/http"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/auth"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/rtc"
)

// SessionAuthenticator はpasskeyモード時のセッションCookie検証とCSRF検査を提供する境界である。
type SessionAuthenticator interface {
	Mode() string
	AuthenticateRequest(r *http.Request) (auth.User, error)
	ValidateCSRF(r *http.Request) (int, string)
}

func (s *Server) authMode() string {
	if s.authenticator != nil && s.authenticator.Mode() != "" {
		return s.authenticator.Mode()
	}
	return config.AuthModeDisabled
}

func (s *Server) authEnabled() bool {
	return s.authMode() == config.AuthModePasskey
}

// authorizeSignalingRequest はpasskeyモード時にCSRFとセッションCookieを検証し、確定したSessionOwnerを返す。
//
// disabledモードでは認証を要求せず、既定ローカル利用者（local-default / "" / member）を返す。
func (s *Server) authorizeSignalingRequest(writer http.ResponseWriter, request *http.Request) (rtc.SessionOwner, bool) {
	if !s.authEnabled() {
		return rtc.DefaultLocalOwner, true
	}
	if status, msg := s.authenticator.ValidateCSRF(request); status != 0 {
		writeError(writer, status, msg)
		return rtc.SessionOwner{}, false
	}
	user, err := s.authenticator.AuthenticateRequest(request)
	if err != nil {
		writeError(writer, http.StatusUnauthorized, "Authentication required.")
		return rtc.SessionOwner{}, false
	}
	return rtc.SessionOwner{
		UserID:      user.UserID,
		DisplayName: user.DisplayName,
		Role:        string(user.Role),
	}, true
}

// isTalkModeAuthorized は認証済みロールが指定された会話・診断モードを開始できるかを判定する。
// 診断モード（echo / playback）はadminロールのみ許可する。
func isTalkModeAuthorized(role string, talkMode string) bool {
	if talkMode == "echo" || talkMode == "playback" {
		return role == string(auth.RoleAdmin)
	}
	return true
}
