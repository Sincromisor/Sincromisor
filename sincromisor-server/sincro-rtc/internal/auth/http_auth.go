package auth

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

type authUserDTO struct {
	UserID      string `json:"user_id"`
	DisplayName string `json:"display_name"`
	Role        Role   `json:"role"`
}

type authMeResponse struct {
	Mode          string       `json:"mode"`
	Initialized   bool         `json:"initialized"`
	Authenticated bool         `json:"authenticated"`
	User          *authUserDTO `json:"user"`
}

type loginOptionsRequest struct{}

type patchMeRequest struct {
	DisplayName string `json:"display_name"`
}

type loginVerifyRequest struct {
	ChallengeID string          `json:"challenge_id"`
	Response    json.RawMessage `json:"response"`
}

func toAuthUserDTO(user User) *authUserDTO {
	return &authUserDTO{
		UserID:      user.UserID,
		DisplayName: user.DisplayName,
		Role:        user.Role,
	}
}

func (h *Handler) handleMe(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		h.handleGetMe(w, r)
	case http.MethodPatch:
		if h.cfg.Mode != config.AuthModePasskey {
			writeJSONError(w, http.StatusNotFound, "Authentication is disabled.")
			return
		}
		h.handlePatchMe(w, r)
	default:
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
	}
}

func (h *Handler) handleGetMe(w http.ResponseWriter, r *http.Request) {
	if h.cfg.Mode != config.AuthModePasskey {
		writeJSON(w, http.StatusOK, authMeResponse{
			Mode:          config.AuthModeDisabled,
			Initialized:   false,
			Authenticated: false,
			User:          nil,
		})
		return
	}
	adminCount, err := h.store.CountActiveAdmins(r.Context())
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "Failed to inspect auth state.")
		return
	}
	resp := authMeResponse{
		Mode:          config.AuthModePasskey,
		Initialized:   adminCount > 0,
		Authenticated: false,
		User:          nil,
	}
	if user, err := h.AuthenticateRequest(r); err == nil {
		resp.Authenticated = true
		resp.User = toAuthUserDTO(user)
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) handlePatchMe(w http.ResponseWriter, r *http.Request) {
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	user, ok := h.requireAuthenticated(w, r)
	if !ok {
		return
	}
	var req patchMeRequest
	if status, msg := decodeStrictJSON(w, r, &req); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	updated, err := h.store.UpdateUser(r.Context(), user.UserID, UpdateUserParams{
		DisplayName: &req.DisplayName,
	})
	if err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("profile_update", "failed", user.UserID, user.UserID, status)
		writeJSONError(w, status, msg)
		return
	}
	h.logAuthEvent("profile_update", "success", user.UserID, user.UserID, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"user": toAuthUserDTO(updated),
	})
}

func (h *Handler) handleLoginOptions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	var req loginOptionsRequest
	if status, msg := decodeStrictJSON(w, r, &req); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	assertion, sessionData, err := h.verifier.BeginDiscoverableLogin()
	if err != nil {
		h.logAuthEvent("login", "failed", "", "", http.StatusInternalServerError)
		writeJSONError(w, http.StatusInternalServerError, "Failed to start WebAuthn login.")
		return
	}
	challengeID, err := h.challenges.Put(ChallengeEntry{
		Kind:        ChallengeKindLogin,
		SessionData: *sessionData,
	})
	if err != nil {
		status, msg := mapAuthError(err)
		writeJSONError(w, status, msg)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"challenge_id": challengeID,
		"public_key":   assertion.Response,
	})
}

func (h *Handler) handleLoginVerify(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	var req loginVerifyRequest
	if status, msg := decodeStrictJSON(w, r, &req); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	if len(req.Response) == 0 {
		writeJSONError(w, http.StatusBadRequest, "WebAuthn response is required.")
		return
	}
	entry, err := h.challenges.Consume(req.ChallengeID, ChallengeKindLogin)
	if err != nil {
		h.logAuthEvent("login", "failed", "", "", http.StatusUnauthorized)
		writeJSONError(w, http.StatusUnauthorized, "Login challenge is invalid or expired.")
		return
	}

	lookup := func(credentialID, userHandle []byte) (User, []Passkey, error) {
		key, lookupErr := h.store.GetPasskey(r.Context(), credentialID)
		if lookupErr != nil {
			return User{}, nil, lookupErr
		}
		if len(userHandle) > 0 && string(userHandle) != key.UserID {
			return User{}, nil, ErrSessionInvalid
		}
		user, userErr := h.store.GetUser(r.Context(), key.UserID)
		if userErr != nil {
			return User{}, nil, userErr
		}
		if !user.IsActive() {
			return User{}, nil, ErrSessionInvalid
		}
		keys, listErr := h.store.ListPasskeysByUser(r.Context(), user.UserID)
		if listErr != nil {
			return User{}, nil, listErr
		}
		return user, keys, nil
	}

	user, cred, err := h.verifier.VerifyDiscoverableLogin(lookup, entry.SessionData, req.Response)
	if err != nil {
		h.logAuthEvent("login", "failed", "", "", http.StatusUnauthorized)
		writeJSONError(w, http.StatusUnauthorized, "Passkey authentication failed.")
		return
	}
	if err := h.store.UpdatePasskeyUsage(r.Context(), cred.CredentialID, cred.SignCount, cred.BackupEligible, cred.BackupState); err != nil {
		h.logAuthEvent("login", "failed", user.UserID, user.UserID, http.StatusInternalServerError)
		writeJSONError(w, http.StatusInternalServerError, "Failed to update passkey usage.")
		return
	}
	rawSession, _, err := h.store.CreateSession(r.Context(), user.UserID, h.absoluteTTL, h.idleTTL)
	if err != nil {
		h.logAuthEvent("login", "failed", user.UserID, user.UserID, http.StatusInternalServerError)
		writeJSONError(w, http.StatusInternalServerError, "Failed to create session.")
		return
	}
	h.setSessionCookie(w, r, rawSession)
	h.logAuthEvent("login", "success", user.UserID, user.UserID, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"user":          toAuthUserDTO(user),
	})
}

func (h *Handler) handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	user, ok := h.requireAuthenticated(w, r)
	if !ok {
		return
	}
	if cookie, err := r.Cookie(SessionCookieName); err == nil && cookie.Value != "" {
		if err := h.store.RevokeSession(r.Context(), cookie.Value); err != nil {
			writeJSONError(w, http.StatusInternalServerError, "Failed to revoke session.")
			return
		}
	}
	h.clearSessionCookie(w, r)
	h.logAuthEvent("logout", "success", user.UserID, user.UserID, http.StatusNoContent)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) handleLogoutAll(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	user, ok := h.requireAuthenticated(w, r)
	if !ok {
		return
	}
	if _, err := h.store.RevokeUserSessionsWithCount(r.Context(), user.UserID); err != nil {
		h.logAuthEvent("logout_all", "failed", user.UserID, user.UserID, http.StatusInternalServerError)
		writeJSONError(w, http.StatusInternalServerError, "Failed to revoke sessions.")
		return
	}
	h.clearSessionCookie(w, r)
	h.logAuthEvent("logout_all", "success", user.UserID, user.UserID, http.StatusNoContent)
	w.WriteHeader(http.StatusNoContent)
}

func mapAuthError(err error) (int, string) {
	switch {
	case errors.Is(err, ErrLastAdmin):
		return http.StatusConflict, "Cannot demote or disable the last active administrator."
	case errors.Is(err, ErrLastPasskey):
		return http.StatusConflict, "Cannot remove the last passkey for this user."
	case errors.Is(err, ErrBootstrapUnavailable):
		return http.StatusConflict, "Bootstrap is no longer available."
	case errors.Is(err, ErrConflict):
		return http.StatusConflict, "Resource already exists."
	case errors.Is(err, ErrNotFound):
		return http.StatusNotFound, "Requested resource was not found."
	case errors.Is(err, ErrInviteInvalid):
		return http.StatusBadRequest, "Invite token is invalid or expired."
	case errors.Is(err, ErrInvalidInput):
		return http.StatusBadRequest, "Invalid request parameters."
	case errors.Is(err, ErrChallengeCapacityExceeded):
		return http.StatusTooManyRequests, "Too many pending authentication challenges."
	case errors.Is(err, ErrSessionInvalid):
		return http.StatusUnauthorized, "Authentication required."
	default:
		return http.StatusInternalServerError, "Internal authentication error."
	}
}
