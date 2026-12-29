package auth

import (
	"net/http"
	"strings"
	"time"
)

type adminUserDTO struct {
	UserID      string       `json:"user_id"`
	DisplayName string       `json:"display_name"`
	Role        Role         `json:"role"`
	DisabledAt  *string      `json:"disabled_at"`
	CreatedAt   string       `json:"created_at"`
	UpdatedAt   string       `json:"updated_at"`
	Passkeys    []passkeyDTO `json:"passkeys"`
}

type adminPatchUserRequest struct {
	DisplayName *string `json:"display_name"`
	Role        *Role   `json:"role"`
	Disabled    *bool   `json:"disabled"`
}

func toAdminUserDTO(user User, keys []Passkey) adminUserDTO {
	var disabledAt *string
	if user.DisabledAt != nil {
		formatted := user.DisabledAt.UTC().Format(time.RFC3339)
		disabledAt = &formatted
	}
	keyDTOs := make([]passkeyDTO, 0, len(keys))
	for _, key := range keys {
		keyDTOs = append(keyDTOs, toPasskeyDTO(key))
	}
	return adminUserDTO{
		UserID:      user.UserID,
		DisplayName: user.DisplayName,
		Role:        user.Role,
		DisabledAt:  disabledAt,
		CreatedAt:   user.CreatedAt.UTC().Format(time.RFC3339),
		UpdatedAt:   user.UpdatedAt.UTC().Format(time.RFC3339),
		Passkeys:    keyDTOs,
	}
}

func (h *Handler) handleAdminUsers(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if _, ok := h.requireAdmin(w, r); !ok {
		return
	}
	users, err := h.store.ListUsers(r.Context())
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "Failed to list users.")
		return
	}
	items := make([]adminUserDTO, 0, len(users))
	for _, user := range users {
		keys, keyErr := h.store.ListPasskeysByUser(r.Context(), user.UserID)
		if keyErr != nil {
			writeJSONError(w, http.StatusInternalServerError, "Failed to list user passkeys.")
			return
		}
		items = append(items, toAdminUserDTO(user, keys))
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": items})
}

func (h *Handler) handleAdminUserByID(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, AdminAPIPrefix+"users/")
	parts := strings.Split(rest, "/")
	if len(parts) == 1 && parts[0] != "" {
		h.handleAdminPatchUser(w, r, parts[0])
		return
	}
	if len(parts) == 2 && parts[1] == "recovery" {
		h.handleAdminCreateUserRecovery(w, r, parts[0])
		return
	}
	if len(parts) == 2 && parts[1] == "revoke-sessions" {
		h.handleAdminRevokeUserSessions(w, r, parts[0])
		return
	}
	if len(parts) == 3 && parts[1] == "passkeys" && parts[2] != "" {
		h.handleAdminDeleteUserPasskey(w, r, parts[0], parts[2])
		return
	}
	writeJSONError(w, http.StatusNotFound, "Admin user endpoint not found.")
}

func (h *Handler) handleAdminPatchUser(w http.ResponseWriter, r *http.Request, targetUserID string) {
	if r.Method != http.MethodPatch {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	actor, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	var req adminPatchUserRequest
	if status, msg := decodeStrictJSON(w, r, &req); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	updated, err := h.store.UpdateUser(r.Context(), targetUserID, UpdateUserParams{
		DisplayName: req.DisplayName,
		Role:        req.Role,
		Disabled:    req.Disabled,
	})
	if err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("role_change", "failed", actor.UserID, targetUserID, status)
		writeJSONError(w, status, msg)
		return
	}
	keys, err := h.store.ListPasskeysByUser(r.Context(), updated.UserID)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "Failed to load user passkeys.")
		return
	}
	h.logAuthEvent("role_change", "success", actor.UserID, updated.UserID, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{"user": toAdminUserDTO(updated, keys)})
}

func (h *Handler) handleAdminDeleteUserPasskey(
	w http.ResponseWriter,
	r *http.Request,
	targetUserID string,
	encodedCredID string,
) {
	if r.Method != http.MethodDelete {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	actor, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	credID, err := decodeCredentialID(encodedCredID)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "Invalid credential_id.")
		return
	}
	if err := h.store.DeletePasskeyAndRevokeSessions(r.Context(), targetUserID, credID, ""); err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("passkey_revoke", "failed", actor.UserID, targetUserID, status)
		writeJSONError(w, status, msg)
		return
	}
	h.logAuthEvent("passkey_revoke", "success", actor.UserID, targetUserID, http.StatusNoContent)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) handleAdminCreateUserRecovery(w http.ResponseWriter, r *http.Request, targetUserID string) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	actor, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	rawToken, inv, err := h.store.CreateRecoveryInvite(r.Context(), targetUserID, actor.UserID, DefaultRecoveryTTL)
	if err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("invite_create", "failed", actor.UserID, targetUserID, status)
		writeJSONError(w, status, msg)
		return
	}
	h.logAuthEvent("invite_create", "success", actor.UserID, targetUserID, http.StatusCreated)
	writeJSON(w, http.StatusCreated, map[string]any{
		"token":  rawToken,
		"path":   "/auth/#recovery=" + rawToken,
		"invite": toAdminInviteDTO(inv),
	})
}

func (h *Handler) handleAdminRevokeUserSessions(w http.ResponseWriter, r *http.Request, targetUserID string) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	actor, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	revokedCount, err := h.store.RevokeUserSessionsWithCount(r.Context(), targetUserID)
	if err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("session_revoke", "failed", actor.UserID, targetUserID, status)
		writeJSONError(w, status, msg)
		return
	}
	h.logAuthEvent("session_revoke", "success", actor.UserID, targetUserID, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"user_id":          targetUserID,
		"revoked_sessions": revokedCount,
	})
}
