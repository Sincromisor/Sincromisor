package auth

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

type registerPreviewRequest struct {
	Token string `json:"token"`
}

type registerOptionsRequest struct {
	Token       string `json:"token"`
	DisplayName string `json:"display_name"`
}

type registerVerifyRequest struct {
	ChallengeID string          `json:"challenge_id"`
	Label       string          `json:"label"`
	Response    json.RawMessage `json:"response"`
}

// handleRegisterPreview は招待・ブートストラップ・復旧トークンを消費せずに種別・ロール・候補表示名を返す。
// URLフラグメント経由だけでなく手動貼り付け時にも復旧と招待を正確に判別するために使う。
func (h *Handler) handleRegisterPreview(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	var req registerPreviewRequest
	if status, msg := decodeStrictJSON(w, r, &req); status != 0 {
		writeJSONError(w, status, msg)
		return
	}

	invite, err := h.store.PeekInvite(r.Context(), strings.TrimSpace(req.Token))
	if err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("invite_preview", "failed", "", "", status)
		writeJSONError(w, status, msg)
		return
	}
	displayNameHint := invite.DisplayNameHint
	if invite.Kind == InviteKindRecovery {
		if targetUser, userErr := h.store.GetUser(r.Context(), invite.TargetUserID); userErr == nil {
			displayNameHint = targetUser.DisplayName
		}
	}
	h.logAuthEvent("invite_preview", "success", "", invite.TargetUserID, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"kind":              invite.Kind,
		"role":              invite.Role,
		"display_name_hint": displayNameHint,
	})
}

func (h *Handler) handleRegisterOptions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	var req registerOptionsRequest
	if status, msg := decodeStrictJSON(w, r, &req); status != 0 {
		writeJSONError(w, status, msg)
		return
	}

	invite, err := h.store.PeekInvite(r.Context(), strings.TrimSpace(req.Token))
	if err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("register", "failed", "", "", status)
		writeJSONError(w, status, msg)
		return
	}

	regUser, existingKeys, err := h.prepareRegistrationTarget(r, invite, req.DisplayName)
	if err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("register", "failed", "", invite.TargetUserID, status)
		writeJSONError(w, status, msg)
		return
	}

	creation, sessionData, err := h.verifier.BeginRegistration(regUser, existingKeys)
	if err != nil {
		h.logAuthEvent("register", "failed", "", regUser.UserID, http.StatusInternalServerError)
		writeJSONError(w, http.StatusInternalServerError, "Failed to start WebAuthn registration.")
		return
	}
	challengeID, err := h.challenges.Put(ChallengeEntry{
		Kind:        ChallengeKindRegister,
		SessionData: *sessionData,
		UserID:      regUser.UserID,
		DisplayName: regUser.DisplayName,
		InviteToken: strings.TrimSpace(req.Token),
		InviteKind:  invite.Kind,
	})
	if err != nil {
		status, msg := mapAuthError(err)
		writeJSONError(w, status, msg)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"challenge_id": challengeID,
		"kind":         invite.Kind,
		"role":         invite.Role,
		"display_name": regUser.DisplayName,
		"public_key":   creation.Response,
	})
}

func (h *Handler) prepareRegistrationTarget(
	r *http.Request,
	invite Invite,
	requestedName string,
) (User, []Passkey, error) {
	if invite.Kind == InviteKindRecovery {
		user, err := h.store.GetUser(r.Context(), invite.TargetUserID)
		if err != nil {
			return User{}, nil, err
		}
		if !user.IsActive() {
			return User{}, nil, ErrInviteInvalid
		}
		keys, err := h.store.ListPasskeysByUser(r.Context(), user.UserID)
		if err != nil {
			return User{}, nil, err
		}
		return user, keys, nil
	}
	nameInput := strings.TrimSpace(requestedName)
	if nameInput == "" {
		nameInput = invite.DisplayNameHint
	}
	displayName, err := NormalizeDisplayName(nameInput)
	if err != nil {
		return User{}, nil, err
	}
	userID, err := NewUserID(time.Now().UTC())
	if err != nil {
		return User{}, nil, err
	}
	return User{
		UserID:      userID,
		DisplayName: displayName,
		Role:        invite.Role,
	}, nil, nil
}

func (h *Handler) handleRegisterVerify(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
		return
	}
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	var req registerVerifyRequest
	if status, msg := decodeStrictJSON(w, r, &req); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	if len(req.Response) == 0 {
		writeJSONError(w, http.StatusBadRequest, "WebAuthn response is required.")
		return
	}
	entry, err := h.challenges.Consume(req.ChallengeID, ChallengeKindRegister)
	if err != nil {
		h.logAuthEvent("register", "failed", "", "", http.StatusBadRequest)
		writeJSONError(w, http.StatusBadRequest, "Registration challenge is invalid or expired.")
		return
	}

	var existingKeys []Passkey
	if entry.InviteKind == InviteKindRecovery {
		existingKeys, err = h.store.ListPasskeysByUser(r.Context(), entry.UserID)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "Failed to load user passkeys.")
			return
		}
	}
	verifiedKey, err := h.verifier.VerifyRegistration(
		User{UserID: entry.UserID, DisplayName: entry.DisplayName},
		existingKeys,
		entry.SessionData,
		req.Response,
	)
	if err != nil {
		h.logAuthEvent("register", "failed", "", entry.UserID, http.StatusBadRequest)
		writeJSONError(w, http.StatusBadRequest, "WebAuthn registration verification failed.")
		return
	}
	verifiedKey.Label = req.Label

	user, _, err := h.store.ConsumeInviteWithPasskey(r.Context(), ConsumeInviteParams{
		RawToken:    entry.InviteToken,
		UserID:      entry.UserID,
		DisplayName: entry.DisplayName,
		Passkey:     verifiedKey,
	})
	if err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("register", "failed", "", entry.UserID, status)
		writeJSONError(w, status, msg)
		return
	}

	rawSession, _, err := h.store.CreateSession(r.Context(), user.UserID, h.absoluteTTL, h.idleTTL)
	if err != nil {
		h.logAuthEvent("register", "failed", user.UserID, user.UserID, http.StatusInternalServerError)
		writeJSONError(w, http.StatusInternalServerError, "Failed to create session.")
		return
	}
	h.setSessionCookie(w, r, rawSession)
	h.logAuthEvent("register", "success", user.UserID, user.UserID, http.StatusOK)
	writeJSON(w, http.StatusOK, map[string]any{
		"authenticated": true,
		"user":          toAuthUserDTO(user),
	})
}
