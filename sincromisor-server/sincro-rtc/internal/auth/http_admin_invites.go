package auth

import (
	"net/http"
	"strings"
	"time"
)

const maxAdminInviteTTL = 7 * 24 * time.Hour

type adminCreateInviteRequest struct {
	Kind            InviteKind `json:"kind"`
	Role            Role       `json:"role"`
	DisplayNameHint string     `json:"display_name_hint"`
	TargetUserID    string     `json:"target_user_id"`
	TTLSeconds      int        `json:"ttl_seconds"`
}

type adminInviteDTO struct {
	TokenHash       string     `json:"token_hash"`
	Kind            InviteKind `json:"kind"`
	TargetUserID    string     `json:"target_user_id,omitempty"`
	Role            Role       `json:"role"`
	DisplayNameHint string     `json:"display_name_hint"`
	CreatedBy       string     `json:"created_by"`
	ExpiresAt       string     `json:"expires_at"`
	CreatedAt       string     `json:"created_at"`
}

func toAdminInviteDTO(inv Invite) adminInviteDTO {
	return adminInviteDTO{
		TokenHash:       inv.TokenHash,
		Kind:            inv.Kind,
		TargetUserID:    inv.TargetUserID,
		Role:            inv.Role,
		DisplayNameHint: inv.DisplayNameHint,
		CreatedBy:       inv.CreatedBy,
		ExpiresAt:       inv.ExpiresAt.UTC().Format(time.RFC3339),
		CreatedAt:       inv.CreatedAt.UTC().Format(time.RFC3339),
	}
}

func (h *Handler) handleAdminInvites(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		if _, ok := h.requireAdmin(w, r); !ok {
			return
		}
		invites, err := h.store.ListActiveInvites(r.Context())
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "Failed to list invites.")
			return
		}
		items := make([]adminInviteDTO, 0, len(invites))
		for _, inv := range invites {
			items = append(items, toAdminInviteDTO(inv))
		}
		writeJSON(w, http.StatusOK, map[string]any{"invites": items})
	case http.MethodPost:
		h.handleAdminCreateInvite(w, r)
	default:
		writeJSONError(w, http.StatusMethodNotAllowed, "Method not allowed.")
	}
}

func (h *Handler) handleAdminCreateInvite(w http.ResponseWriter, r *http.Request) {
	if status, msg := h.ValidateCSRF(r); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	actor, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	var req adminCreateInviteRequest
	if status, msg := decodeStrictJSON(w, r, &req); status != 0 {
		writeJSONError(w, status, msg)
		return
	}
	ttl := time.Duration(req.TTLSeconds) * time.Second
	if req.TTLSeconds < 0 || ttl > maxAdminInviteTTL {
		writeJSONError(w, http.StatusBadRequest, "Invalid ttl_seconds.")
		return
	}

	kind := req.Kind
	if kind == "" {
		kind = InviteKindInvite
	}
	switch kind {
	case InviteKindInvite:
		role := req.Role
		if role == "" {
			role = RoleMember
		}
		rawToken, inv, err := h.store.CreateInvite(r.Context(), CreateInviteParams{
			Role:            role,
			DisplayNameHint: req.DisplayNameHint,
			CreatedBy:       actor.UserID,
			TTL:             ttl,
		})
		if err != nil {
			status, msg := mapAuthError(err)
			h.logAuthEvent("invite_create", "failed", actor.UserID, "", status)
			writeJSONError(w, status, msg)
			return
		}
		h.logAuthEvent("invite_create", "success", actor.UserID, "", http.StatusCreated)
		writeJSON(w, http.StatusCreated, map[string]any{
			"token":  rawToken,
			"path":   "/auth/#invite=" + rawToken,
			"invite": toAdminInviteDTO(inv),
		})
	case InviteKindRecovery:
		rawToken, inv, err := h.store.CreateRecoveryInvite(r.Context(), req.TargetUserID, actor.UserID, ttl)
		if err != nil {
			status, msg := mapAuthError(err)
			h.logAuthEvent("invite_create", "failed", actor.UserID, req.TargetUserID, status)
			writeJSONError(w, status, msg)
			return
		}
		h.logAuthEvent("invite_create", "success", actor.UserID, req.TargetUserID, http.StatusCreated)
		writeJSON(w, http.StatusCreated, map[string]any{
			"token":  rawToken,
			"path":   "/auth/#recovery=" + rawToken,
			"invite": toAdminInviteDTO(inv),
		})
	default:
		writeJSONError(w, http.StatusBadRequest, "Invite kind must be invite or recovery.")
	}
}

func (h *Handler) handleAdminInviteByHash(w http.ResponseWriter, r *http.Request) {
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
	tokenHash := strings.TrimPrefix(r.URL.Path, AdminAPIPrefix+"invites/")
	if tokenHash == "" || strings.Contains(tokenHash, "/") {
		writeJSONError(w, http.StatusNotFound, "Invite endpoint not found.")
		return
	}
	if err := h.store.RevokeInvite(r.Context(), tokenHash); err != nil {
		status, msg := mapAuthError(err)
		h.logAuthEvent("invite_revoke", "failed", actor.UserID, "", status)
		writeJSONError(w, status, msg)
		return
	}
	h.logAuthEvent("invite_revoke", "success", actor.UserID, "", http.StatusNoContent)
	w.WriteHeader(http.StatusNoContent)
}
