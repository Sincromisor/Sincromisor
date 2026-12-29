package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

func TestHTTPProfileUpdatePreviewAndSessionRevocation(t *testing.T) {
	now := time.Date(2026, 12, 30, 1, 0, 0, 0, time.UTC)
	origin := "https://sincro.home.arpa"
	handler, store, logBuf := newTestPasskeyHandler(t, &now, origin)
	ctx := context.Background()

	// 1. ブートストラップトークンのpreviewはトークンを消費せずkind=bootstrapを返す。
	bootToken, _, err := store.CreateBootstrapInvite(ctx, DefaultBootstrapTTL)
	if err != nil {
		t.Fatalf("CreateBootstrapInvite() error = %v", err)
	}
	previewRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/register/preview", origin, nil, map[string]string{
		"token": bootToken,
	})
	if previewRec.Code != http.StatusOK {
		t.Fatalf("preview(bootstrap) status = %d, body = %s", previewRec.Code, previewRec.Body.String())
	}
	var previewBody struct {
		Kind            InviteKind `json:"kind"`
		Role            Role       `json:"role"`
		DisplayNameHint string     `json:"display_name_hint"`
	}
	if err := json.Unmarshal(previewRec.Body.Bytes(), &previewBody); err != nil {
		t.Fatalf("decode preview(bootstrap): %v", err)
	}
	if previewBody.Kind != InviteKindBootstrap || previewBody.Role != RoleAdmin {
		t.Fatalf("preview(bootstrap) = %+v", previewBody)
	}
	// preview後もトークンは未消費で有効なまま。
	if _, err := store.PeekInvite(ctx, bootToken); err != nil {
		t.Fatalf("bootstrap token was consumed by preview: %v", err)
	}

	// 管理者とメンバーを作成。
	adminUser, _, err := store.ConsumeInviteWithPasskey(ctx, ConsumeInviteParams{
		RawToken:    bootToken,
		DisplayName: "Admin Initial",
		Passkey: Passkey{
			CredentialID: []byte("admin-cred-1"),
			PublicKey:    []byte("admin-pub-1"),
		},
	})
	if err != nil {
		t.Fatalf("ConsumeInviteWithPasskey(admin) error = %v", err)
	}
	if _, err := store.AddPasskey(ctx, Passkey{
		CredentialID: []byte("admin-cred-2"),
		UserID:       adminUser.UserID,
		PublicKey:    []byte("admin-pub-2"),
	}); err != nil {
		t.Fatalf("AddPasskey(admin-2) error = %v", err)
	}
	adminRaw1, _, err := store.CreateSession(ctx, adminUser.UserID, DefaultSessionAbsoluteTTL, DefaultSessionIdleTTL)
	if err != nil {
		t.Fatalf("CreateSession(admin1) error = %v", err)
	}
	adminRaw2, _, err := store.CreateSession(ctx, adminUser.UserID, DefaultSessionAbsoluteTTL, DefaultSessionIdleTTL)
	if err != nil {
		t.Fatalf("CreateSession(admin2) error = %v", err)
	}
	adminCookie1 := &http.Cookie{Name: SessionCookieName, Value: adminRaw1}
	adminCookie2 := &http.Cookie{Name: SessionCookieName, Value: adminRaw2}

	// 2. PATCH /api/v1/auth/me で本人の表示名を更新できる。
	patchRec := doAuthRequest(t, handler, http.MethodPatch, "/api/v1/auth/me", origin, adminCookie1, map[string]string{
		"display_name": "Admin Renamed",
	})
	if patchRec.Code != http.StatusOK {
		t.Fatalf("PATCH /me status = %d, body = %s", patchRec.Code, patchRec.Body.String())
	}
	var patchResp struct {
		User authUserDTO `json:"user"`
	}
	if err := json.Unmarshal(patchRec.Body.Bytes(), &patchResp); err != nil {
		t.Fatalf("decode PATCH /me: %v", err)
	}
	if patchResp.User.DisplayName != "Admin Renamed" {
		t.Fatalf("updated display_name = %q, want Admin Renamed", patchResp.User.DisplayName)
	}

	// 3. 本人によるPasskey削除は現在セッション(adminCookie1)を維持し、他セッション(adminCookie2)を失効する。
	delSelfRec := doAuthRequest(t, handler, http.MethodDelete, "/api/v1/auth/passkeys/"+encodeCredentialID([]byte("admin-cred-2")), origin, adminCookie1, nil)
	if delSelfRec.Code != http.StatusNoContent {
		t.Fatalf("self DELETE passkey status = %d, body = %s", delSelfRec.Code, delSelfRec.Body.String())
	}
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/auth/passkeys", origin, adminCookie1, nil); rec.Code != http.StatusOK {
		t.Fatalf("current session should remain valid after self passkey delete, got %d", rec.Code)
	}
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/auth/passkeys", origin, adminCookie2, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("other session should be revoked after self passkey delete, got %d", rec.Code)
	}

	// 4. 招待・復旧トークンのpreview確認（表示名候補・復旧時は最新表示名を返す）。
	inviteToken, _, err := store.CreateInvite(ctx, CreateInviteParams{
		Role:            RoleMember,
		DisplayNameHint: "Hanako",
		CreatedBy:       adminUser.UserID,
	})
	if err != nil {
		t.Fatalf("CreateInvite() error = %v", err)
	}
	invPreviewRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/register/preview", origin, nil, map[string]string{
		"token": inviteToken,
	})
	if invPreviewRec.Code != http.StatusOK {
		t.Fatalf("preview(invite) status = %d", invPreviewRec.Code)
	}
	_ = json.Unmarshal(invPreviewRec.Body.Bytes(), &previewBody)
	if previewBody.Kind != InviteKindInvite || previewBody.Role != RoleMember || previewBody.DisplayNameHint != "Hanako" {
		t.Fatalf("preview(invite) = %+v", previewBody)
	}

	memberUser, _, err := store.ConsumeInviteWithPasskey(ctx, ConsumeInviteParams{
		RawToken:    inviteToken,
		DisplayName: "Hanako",
		Passkey: Passkey{
			CredentialID: []byte("member-cred-1"),
			PublicKey:    []byte("member-pub-1"),
		},
	})
	if err != nil {
		t.Fatalf("ConsumeInviteWithPasskey(member) error = %v", err)
	}
	if _, err := store.AddPasskey(ctx, Passkey{
		CredentialID: []byte("member-cred-2"),
		UserID:       memberUser.UserID,
		PublicKey:    []byte("member-pub-2"),
	}); err != nil {
		t.Fatalf("AddPasskey(member-2) error = %v", err)
	}
	recovToken, _, err := store.CreateRecoveryInvite(ctx, memberUser.UserID, adminUser.UserID, DefaultRecoveryTTL)
	if err != nil {
		t.Fatalf("CreateRecoveryInvite() error = %v", err)
	}
	recovPreviewRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/register/preview", origin, nil, map[string]string{
		"token": recovToken,
	})
	if recovPreviewRec.Code != http.StatusOK {
		t.Fatalf("preview(recovery) status = %d", recovPreviewRec.Code)
	}
	_ = json.Unmarshal(recovPreviewRec.Body.Bytes(), &previewBody)
	if previewBody.Kind != InviteKindRecovery || previewBody.DisplayNameHint != "Hanako" {
		t.Fatalf("preview(recovery) = %+v", previewBody)
	}
	// 無効トークンは400。
	if badPreview := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/register/preview", origin, nil, map[string]string{"token": "no-such-token"}); badPreview.Code != http.StatusBadRequest {
		t.Fatalf("preview(invalid) status = %d, want 400", badPreview.Code)
	}

	// 5. 管理者によるPasskey失効は対象ユーザーの全セッションを失効する。
	memberRaw1, _, err := store.CreateSession(ctx, memberUser.UserID, DefaultSessionAbsoluteTTL, DefaultSessionIdleTTL)
	if err != nil {
		t.Fatalf("CreateSession(member1) error = %v", err)
	}
	memberCookie1 := &http.Cookie{Name: SessionCookieName, Value: memberRaw1}
	adminDelRec := doAuthRequest(
		t,
		handler,
		http.MethodDelete,
		"/api/v1/admin/users/"+memberUser.UserID+"/passkeys/"+encodeCredentialID([]byte("member-cred-2")),
		origin,
		adminCookie1,
		nil,
	)
	if adminDelRec.Code != http.StatusNoContent {
		t.Fatalf("admin DELETE passkey status = %d, body = %s", adminDelRec.Code, adminDelRec.Body.String())
	}
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/auth/passkeys", origin, memberCookie1, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("member session should be revoked after admin passkey delete, got %d", rec.Code)
	}

	// 6. 管理者によるrevoke-sessionsと本人によるlogout-all。
	memberRaw2, _, err := store.CreateSession(ctx, memberUser.UserID, DefaultSessionAbsoluteTTL, DefaultSessionIdleTTL)
	if err != nil {
		t.Fatalf("CreateSession(member2) error = %v", err)
	}
	memberCookie2 := &http.Cookie{Name: SessionCookieName, Value: memberRaw2}
	revokeRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/admin/users/"+memberUser.UserID+"/revoke-sessions", origin, adminCookie1, map[string]any{})
	if revokeRec.Code != http.StatusOK {
		t.Fatalf("admin revoke-sessions status = %d, body = %s", revokeRec.Code, revokeRec.Body.String())
	}
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/auth/passkeys", origin, memberCookie2, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("member session should be revoked after admin revoke-sessions, got %d", rec.Code)
	}

	adminRaw3, _, err := store.CreateSession(ctx, adminUser.UserID, DefaultSessionAbsoluteTTL, DefaultSessionIdleTTL)
	if err != nil {
		t.Fatalf("CreateSession(admin3) error = %v", err)
	}
	adminCookie3 := &http.Cookie{Name: SessionCookieName, Value: adminRaw3}
	logoutAllRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/logout-all", origin, adminCookie1, map[string]any{})
	if logoutAllRec.Code != http.StatusNoContent {
		t.Fatalf("logout-all status = %d, body = %s", logoutAllRec.Code, logoutAllRec.Body.String())
	}
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/auth/passkeys", origin, adminCookie1, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("adminCookie1 should be revoked after logout-all, got %d", rec.Code)
	}
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/auth/passkeys", origin, adminCookie3, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("adminCookie3 should be revoked after logout-all, got %d", rec.Code)
	}
	if !strings.Contains(logBuf.String(), `"action":"profile_update"`) ||
		!strings.Contains(logBuf.String(), `"action":"logout_all"`) ||
		!strings.Contains(logBuf.String(), `"action":"invite_preview"`) {
		t.Fatalf("audit logs missing expected actions: %s", logBuf.String())
	}
}

func TestDisabledModeFailClosesNewAuthEndpoints(t *testing.T) {
	disabledHandler, err := NewHandler(HandlerConfig{
		Auth: config.AuthConfig{Mode: config.AuthModeDisabled},
	})
	if err != nil {
		t.Fatalf("NewHandler(disabled) error = %v", err)
	}
	for _, ep := range []struct {
		method string
		path   string
	}{
		{http.MethodPatch, "/api/v1/auth/me"},
		{http.MethodPost, "/api/v1/auth/register/preview"},
		{http.MethodPost, "/api/v1/auth/logout-all"},
		{http.MethodPost, "/api/v1/admin/users/01TESTUSER0000000000000000/revoke-sessions"},
	} {
		rec := httptest.NewRecorder()
		disabledHandler.ServeHTTP(rec, httptest.NewRequest(ep.method, ep.path, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("disabled %s %s status = %d, want 404", ep.method, ep.path, rec.Code)
		}
	}
}
