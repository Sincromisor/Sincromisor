package auth

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

const (
	// SessionCookieName はブラウザーへ発行するサーバー側セッションCookie名である。
	SessionCookieName = "sincro_session"
	// AuthAPIPrefix は認証エンドポイント群の共通パス接頭辞である。
	AuthAPIPrefix = "/api/v1/auth/"
	// AdminAPIPrefix は管理者専用エンドポイント群の共通パス接頭辞である。
	AdminAPIPrefix = "/api/v1/admin/"

	maxAuthRequestBytes = 64 << 10
)

// HandlerConfig は認証・ユーザー管理HTTPハンドラの構築に必要な依存と設定をまとめる。
type HandlerConfig struct {
	Auth           config.AuthConfig
	Store          *Store
	Challenges     *ChallengeStore
	Verifier       WebAuthnVerifier
	FamilyProxy    *FamilyMemoryProxy
	Logger         *slog.Logger
	AbsoluteTTL    time.Duration
	IdleTTL        time.Duration
	AdminSubrouter http.Handler
}

// Handler は/api/v1/auth/*および/api/v1/admin/*のHTTP境界とセッション検証・CSRF防御を提供する。
//
// SINCRO_AUTH_MODE=disabled時はGET /api/v1/auth/meのみ応答し、他の認証・管理経路は404でフェイルクローズする。
type Handler struct {
	cfg            config.AuthConfig
	store          *Store
	challenges     *ChallengeStore
	verifier       WebAuthnVerifier
	familyProxy    *FamilyMemoryProxy
	logger         *slog.Logger
	absoluteTTL    time.Duration
	idleTTL        time.Duration
	adminSubrouter http.Handler
	mux            *http.ServeMux
}

// NewHandler は認証モードに応じたHTTPハンドラを構築する。
// passkeyモード時はStore・Challenges・Verifierが必須である。
func NewHandler(cfg HandlerConfig) (*Handler, error) {
	if err := cfg.Auth.Validate(); err != nil {
		return nil, err
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	absTTL := cfg.AbsoluteTTL
	if absTTL <= 0 {
		absTTL = DefaultSessionAbsoluteTTL
	}
	idleTTL := cfg.IdleTTL
	if idleTTL <= 0 {
		idleTTL = DefaultSessionIdleTTL
	}
	h := &Handler{
		cfg:            cfg.Auth,
		store:          cfg.Store,
		challenges:     cfg.Challenges,
		verifier:       cfg.Verifier,
		familyProxy:    cfg.FamilyProxy,
		logger:         logger,
		absoluteTTL:    absTTL,
		idleTTL:        idleTTL,
		adminSubrouter: cfg.AdminSubrouter,
	}
	if cfg.Auth.Mode == config.AuthModePasskey {
		if cfg.Store == nil || cfg.Challenges == nil || cfg.Verifier == nil {
			return nil, errors.New("passkey mode requires store, challenge store, and webauthn verifier")
		}
	}
	h.mux = h.buildMux()
	return h, nil
}

// Mode は現在の認証動作モード（disabled または passkey）を返す。
func (h *Handler) Mode() string {
	return h.cfg.Mode
}

// ServeHTTP は/api/v1/auth/*と/api/v1/admin/*のHTTP要求を処理する。
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.mux.ServeHTTP(w, r)
}

func (h *Handler) buildMux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc(AuthAPIPrefix+"me", h.handleMe)
	if h.cfg.Mode != config.AuthModePasskey {
		// disabled時はGET /api/v1/auth/me以外をすべてフェイルクローズする。
		failClosed := func(w http.ResponseWriter, _ *http.Request) {
			writeJSONError(w, http.StatusNotFound, "Authentication is disabled.")
		}
		mux.HandleFunc(AuthAPIPrefix, failClosed)
		mux.HandleFunc(AdminAPIPrefix, failClosed)
		return mux
	}
	mux.HandleFunc(AuthAPIPrefix+"register/preview", h.handleRegisterPreview)
	mux.HandleFunc(AuthAPIPrefix+"register/options", h.handleRegisterOptions)
	mux.HandleFunc(AuthAPIPrefix+"register/verify", h.handleRegisterVerify)
	mux.HandleFunc(AuthAPIPrefix+"login/options", h.handleLoginOptions)
	mux.HandleFunc(AuthAPIPrefix+"login/verify", h.handleLoginVerify)
	mux.HandleFunc(AuthAPIPrefix+"logout-all", h.handleLogoutAll)
	mux.HandleFunc(AuthAPIPrefix+"logout", h.handleLogout)
	mux.HandleFunc(AuthAPIPrefix+"passkeys/options", h.handlePasskeyOptions)
	mux.HandleFunc(AuthAPIPrefix+"passkeys/verify", h.handlePasskeyAdd)
	mux.HandleFunc(AuthAPIPrefix+"passkeys/", h.handlePasskeyByID)
	mux.HandleFunc(AuthAPIPrefix+"passkeys", h.handlePasskeys)
	mux.HandleFunc(AdminAPIPrefix+"users/", h.handleAdminUserByID)
	mux.HandleFunc(AdminAPIPrefix+"users", h.handleAdminUsers)
	mux.HandleFunc(AdminAPIPrefix+"invites/", h.handleAdminInviteByHash)
	mux.HandleFunc(AdminAPIPrefix+"invites", h.handleAdminInvites)
	if h.adminSubrouter != nil {
		mux.Handle(AdminAPIPrefix+"family-memory/", h.requireAdminHandler(h.adminSubrouter))
	} else {
		mux.HandleFunc(AdminAPIPrefix+"family-memory/", h.handleAdminFamilyMemory)
	}
	mux.HandleFunc(AuthAPIPrefix, func(w http.ResponseWriter, _ *http.Request) {
		writeJSONError(w, http.StatusNotFound, "Auth endpoint not found.")
	})
	mux.HandleFunc(AdminAPIPrefix, func(w http.ResponseWriter, _ *http.Request) {
		writeJSONError(w, http.StatusNotFound, "Admin endpoint not found.")
	})
	return mux
}

// AuthenticateRequest はsincro_session Cookieを検証して認証済みUserを返す。
//
// passkeyモード以外や未認証・失効・期限切れ・無効ユーザーの場合はErrSessionInvalidを返す。
func (h *Handler) AuthenticateRequest(r *http.Request) (User, error) {
	if h.cfg.Mode != config.AuthModePasskey || h.store == nil {
		return User{}, ErrSessionInvalid
	}
	cookie, err := r.Cookie(SessionCookieName)
	if err != nil || cookie.Value == "" {
		return User{}, ErrSessionInvalid
	}
	_, user, err := h.store.ValidateSession(r.Context(), cookie.Value, h.idleTTL)
	if err != nil {
		return User{}, err
	}
	return user, nil
}

// ValidateCSRF は状態変更APIに対してOrigin完全一致・Sec-Fetch-Site・JSON Content-Typeを検証する。
func (h *Handler) ValidateCSRF(r *http.Request) (int, string) {
	origin := strings.ToLower(strings.TrimSpace(r.Header.Get("Origin")))
	if origin == "" || !slices.Contains(h.cfg.Origins, origin) {
		return http.StatusForbidden, "Invalid request origin."
	}
	if secFetch := strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")); secFetch != "" && secFetch != "same-origin" {
		return http.StatusForbidden, "Cross-site request rejected."
	}
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return http.StatusUnsupportedMediaType, "Content-Type application/json is required."
	}
	return 0, ""
}

func (h *Handler) requireAuthenticated(w http.ResponseWriter, r *http.Request) (User, bool) {
	user, err := h.AuthenticateRequest(r)
	if err != nil {
		writeJSONError(w, http.StatusUnauthorized, "Authentication required.")
		return User{}, false
	}
	return user, true
}

func (h *Handler) requireAdmin(w http.ResponseWriter, r *http.Request) (User, bool) {
	user, ok := h.requireAuthenticated(w, r)
	if !ok {
		return User{}, false
	}
	if user.Role != RoleAdmin {
		writeJSONError(w, http.StatusForbidden, "Administrator role required.")
		return User{}, false
	}
	return user, true
}

func (h *Handler) requireAdminHandler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			if status, msg := h.ValidateCSRF(r); status != 0 {
				writeJSONError(w, status, msg)
				return
			}
		}
		if _, ok := h.requireAdmin(w, r); !ok {
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) setSessionCookie(w http.ResponseWriter, r *http.Request, rawToken string) {
	secure := h.cfg.HasHTTPSOrigin() || r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    rawToken,
		Path:     "/",
		MaxAge:   int(h.absoluteTTL.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   secure,
	})
}

func (h *Handler) clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	secure := h.cfg.HasHTTPSOrigin() || r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   secure,
	})
}

func (h *Handler) logAuthEvent(action, outcome, actorUserID, targetUserID string, statusCode int) {
	attrs := []any{
		"event", "auth_event",
		"action", action,
		"outcome", outcome,
		"status_code", statusCode,
	}
	if actorUserID != "" {
		attrs = append(attrs, "actor_user_id", actorUserID)
	}
	if targetUserID != "" {
		attrs = append(attrs, "target_user_id", targetUserID)
	}
	if outcome == "success" {
		h.logger.Info("auth event", attrs...)
		return
	}
	h.logger.Warn("auth event rejected", attrs...)
}

func decodeStrictJSON(w http.ResponseWriter, r *http.Request, dst any) (int, string) {
	r.Body = http.MaxBytesReader(w, r.Body, maxAuthRequestBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return http.StatusRequestEntityTooLarge, "Request body too large."
		}
		return http.StatusBadRequest, "Invalid JSON request body."
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return http.StatusBadRequest, "Unexpected trailing JSON data."
	}
	return 0, ""
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeJSONError(w http.ResponseWriter, status int, detail string) {
	writeJSON(w, status, map[string]string{"detail": detail})
}

func encodeCredentialID(raw []byte) string {
	return base64.RawURLEncoding.EncodeToString(raw)
}

func decodeCredentialID(encoded string) ([]byte, error) {
	if encoded == "" {
		return nil, ErrInvalidInput
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil || len(raw) == 0 {
		return nil, ErrInvalidInput
	}
	return raw, nil
}
