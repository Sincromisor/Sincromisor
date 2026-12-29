package auth

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

type passkeyDTO struct {
	CredentialID   string   `json:"credential_id"`
	Label          string   `json:"label"`
	Transports     []string `json:"transports"`
	BackupEligible bool     `json:"backup_eligible"`
	BackupState    bool     `json:"backup_state"`
	CreatedAt      string   `json:"created_at"`
	LastUsedAt     *string  `json:"last_used_at"`
}

type addPasskeyOptionsRequest struct{}

type addPasskeyVerifyRequest struct {
	ChallengeID string          `json:"challenge_id"`
	Label       string          `json:"label"`
	Response    json.RawMessage `json:"response"`
}

func toPasskeyDTO(key Passkey) passkeyDTO {
	var lastUsed *string
	if key.LastUsedAt != nil {
		formatted := key.LastUsedAt.UTC().Format(time.RFC3339)
		lastUsed = &formatted
	}
	transports := key.Transports
	if transports == nil {
		transports = []string{}
	}
	return passkeyDTO{
		CredentialID:   encodeCredentialID(key.CredentialID),
		Label:          key.Label,
		Transports:     transports,
		BackupEligible: key.BackupEligible,
		BackupState:    key.BackupState,
		CreatedAt:      key.CreatedAt.UTC().Format(time.RFC3339),
		LastUsedAt:     lastUsed,
	}
}

func (h *Handler) handlePasskeys(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		h.handlePasskeyList(w, r)
	case http.MethodPost:
		h.handlePasskeyAdd(w, r)
	default:
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
	}
}

func (h *Handler) handlePasskeyList(w http.ResponseWriter, r *http.Request) {
	user, ok := h.requireAuthenticated(w, r)
	if !ok {
		return
	}
	keys, err := h.store.ListPasskeysByUser(r.Context(), user.UserID)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "Failed to list passkeys.")
		return
	}
	items := make([]passkeyDTO, 0, len(keys))
	for _, key := range keys {
		items = append(items, toPasskeyDTO(key))
	}
	writeJSON(w, http.StatusOK, map[string]any{"passkeys": items})
}

func (h *Handler) handlePasskeyOptions(w http.ResponseWriter, r *http.Request) {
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
	var req addPasskeyOptionsRequest
	if status, msg := decodeStrictJSON(w, r, &req); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	existing, err := h.store.ListPasskeysByUser(r.Context(), user.UserID)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "Failed to list existing passkeys.")
		return
	}
	creation, sessionData, err := h.verifier.BeginRegistration(user, existing)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "Failed to start passkey registration.")
		return
	}
	challengeID, err := h.challenges.Put(ChallengeEntry{
		Kind:        ChallengeKindAddPasskey,
		SessionData: *sessionData,
		UserID:      user.UserID,
		DisplayName: user.DisplayName,
	})
	if err != nil {
		status, msg := mapAuthError(err)
		writeJSONError(w, status, msg)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"challenge_id": challengeID,
		"public_key":   creation.Response,
	})
}

func (h *Handler) handlePasskeyAdd(w http.ResponseWriter, r *http.Request) {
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
	var req addPasskeyVerifyRequest
	if status, msg := decodeStrictJSON(w, r, &req); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	if len(req.Response) == 0 {
		writeJSONError(w, http.StatusBadRequest, "WebAuthn response is required.")
		return
	}
	entry, err := h.challenges.Consume(req.ChallengeID, ChallengeKindAddPasskey)
	if err != nil || entry.UserID != user.UserID {
		h.logAuthEvent("register", "failed", user.UserID, user.UserID, http.StatusBadRequest)
		writeJSONError(w, http.StatusBadRequest, "Passkey registration challenge is invalid or expired.")
		return
	}
	existing, err := h.store.ListPasskeysByUser(r.Context(), user.UserID)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "Failed to load user passkeys.")
		return
	}
	verifiedKey, err := h.verifier.VerifyRegistration(user, existing, entry.SessionData, req.Response)
	if err != nil {
		h.logAuthEvent("register", "failed", user.UserID, user.UserID, http.StatusBadRequest)
		writeJSONError(w, http.StatusBadRequest, "WebAuthn registration verification failed.")
		return
	}
	verifiedKey.Label = req.Label
	created, err := h.store.AddPasskey(r.Context(), verifiedKey)
	if err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("register", "failed", user.UserID, user.UserID, status)
		writeJSONError(w, status, msg)
		return
	}
	h.logAuthEvent("register", "success", user.UserID, user.UserID, http.StatusCreated)
	writeJSON(w, http.StatusCreated, map[string]any{"passkey": toPasskeyDTO(created)})
}

func (h *Handler) handlePasskeyByID(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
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
	encodedID := strings.TrimPrefix(r.URL.Path, AuthAPIPrefix+"passkeys/")
	if strings.Contains(encodedID, "/") {
		writeJSONError(w, http.StatusNotFound, "Passkey endpoint not found.")
		return
	}
	credID, err := decodeCredentialID(encodedID)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "Invalid credential_id.")
		return
	}
	keepSessionToken := ""
	if cookie, cookieErr := r.Cookie(SessionCookieName); cookieErr == nil {
		keepSessionToken = cookie.Value
	}
	if err := h.store.DeletePasskeyAndRevokeSessions(r.Context(), user.UserID, credID, keepSessionToken); err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("passkey_revoke", "failed", user.UserID, user.UserID, status)
		writeJSONError(w, status, msg)
		return
	}
	h.logAuthEvent("passkey_revoke", "success", user.UserID, user.UserID, http.StatusNoContent)
	w.WriteHeader(http.StatusNoContent)
}
