package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

func TestFamilyMemoryAdminProxyAuthHeadersAllowlistAndRedaction(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	origin := "https://sincro.home.arpa"
	const secretToken = "SUPER-SECRET-AGENT-ADMIN-TOKEN-1234567890"

	type capturedReq struct {
		method   string
		path     string
		query    string
		auth     string
		role     string
		actorID  string
		cookie   string
		extraHdr string
		body     string
	}
	var last capturedReq
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var buf bytes.Buffer
		_, _ = buf.ReadFrom(r.Body)
		last = capturedReq{
			method:   r.Method,
			path:     r.URL.Path,
			query:    r.URL.RawQuery,
			auth:     r.Header.Get("Authorization"),
			role:     r.Header.Get("X-Sincro-Speaker-Role"),
			actorID:  r.Header.Get("X-Sincro-Admin-User-Id"),
			cookie:   r.Header.Get("Cookie"),
			extraHdr: r.Header.Get("X-Browser-Spoof"),
			body:     buf.String(),
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	t.Cleanup(upstream.Close)

	tokenFile := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(tokenFile, []byte(secretToken+"\n"), 0o600); err != nil {
		t.Fatalf("write token file: %v", err)
	}

	dbPath := filepath.Join(t.TempDir(), "auth.db")
	store, err := OpenStore(dbPath, func() time.Time { return now })
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	adminUser, err := store.CreateUser(ctx, CreateUserParams{DisplayName: "Admin", Role: RoleAdmin})
	if err != nil {
		t.Fatalf("CreateUser(admin): %v", err)
	}
	memberUser, err := store.CreateUser(ctx, CreateUserParams{DisplayName: "Member", Role: RoleMember})
	if err != nil {
		t.Fatalf("CreateUser(member): %v", err)
	}
	guestUser, err := store.CreateUser(ctx, CreateUserParams{DisplayName: "Guest", Role: RoleGuest})
	if err != nil {
		t.Fatalf("CreateUser(guest): %v", err)
	}
	adminTok, _, _ := store.CreateSession(ctx, adminUser.UserID, 0, 0)
	memberTok, _, _ := store.CreateSession(ctx, memberUser.UserID, 0, 0)
	guestTok, _, _ := store.CreateSession(ctx, guestUser.UserID, 0, 0)

	cctx, cancel := context.WithCancel(context.Background())
	challenges := NewChallengeStore(cctx, DefaultChallengeTTL, DefaultChallengeCapacity, func() time.Time { return now })
	t.Cleanup(func() {
		cancel()
		challenges.Wait()
	})

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	handler, err := NewHandler(HandlerConfig{
		Auth: config.AuthConfig{
			Mode:       config.AuthModePasskey,
			RPID:       "sincro.home.arpa",
			RPName:     "Sincromisor",
			RawOrigins: origin,
			DBPath:     dbPath,
		},
		Store:       store,
		Challenges:  challenges,
		Verifier:    &stubWebAuthnVerifier{},
		FamilyProxy: NewFamilyMemoryProxy(upstream.URL, "", tokenFile, upstream.Client()),
		Logger:      logger,
	})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}

	// 1. 未認証 -> 401、member/guest -> 403。
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/admin/family-memory/items", "", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth status = %d, want 401", rec.Code)
	}
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/admin/family-memory/items", "", &http.Cookie{Name: SessionCookieName, Value: memberTok}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("member status = %d, want 403", rec.Code)
	}
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/admin/family-memory/items", "", &http.Cookie{Name: SessionCookieName, Value: guestTok}, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("guest status = %d, want 403", rec.Code)
	}

	// 2. admin セッションでの許可パス中継: Cookie/任意ヘッダー非転送、Bearer/Role/AdminUserId付与。
	req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/family-memory/items?kind=shared&limit=10", nil)
	req.AddCookie(&http.Cookie{Name: SessionCookieName, Value: adminTok})
	req.Header.Set("X-Browser-Spoof", "must-not-forward")
	req.Header.Set("Authorization", "Bearer attacker-token")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("admin GET /items status = %d body = %s", rec.Code, rec.Body.String())
	}
	if last.path != "/api/sincro/family-memory/items" || last.query != "kind=shared&limit=10" {
		t.Fatalf("upstream path/query = %q ? %q", last.path, last.query)
	}
	if last.auth != "Bearer "+secretToken || last.role != "admin" || last.actorID != adminUser.UserID {
		t.Fatalf("upstream auth headers = %+v", last)
	}
	if last.cookie != "" || last.extraHdr != "" {
		t.Fatalf("browser headers leaked to upstream: cookie=%q extra=%q", last.cookie, last.extraHdr)
	}

	// 3. PUT /members/:userId と PATCH /items/:id の許可確認。
	adminCookie := &http.Cookie{Name: SessionCookieName, Value: adminTok}
	if putRec := doAuthRequest(t, handler, http.MethodPut, "/api/v1/admin/family-memory/members/"+memberUser.UserID, origin, adminCookie, map[string]any{
		"display_name": "Member",
		"nickname":     "みく",
		"relationship": "妹",
	}); putRec.Code != http.StatusOK {
		t.Fatalf("PUT /members status = %d body = %s", putRec.Code, putRec.Body.String())
	}
	if last.path != "/api/sincro/family-memory/members/"+memberUser.UserID || last.method != http.MethodPut {
		t.Fatalf("PUT upstream = %s %s", last.method, last.path)
	}

	// 4. 許可外パス（Mastra Studio・任意 /api・パストラバーサル）は上流へ中継せず拒否する。
	for _, badPath := range []string{
		"/api/v1/admin/family-memory/consolidate",
		"/api/v1/admin/family-memory/agents",
		"/api/v1/admin/family-memory/items/id/extra",
		"/api/v1/admin/family-memory/items/%2e%2e",
	} {
		badRec := doAuthRequest(t, handler, http.MethodGet, badPath, "", adminCookie, nil)
		if badRec.Code != http.StatusNotFound {
			t.Fatalf("disallowed path %s status = %d, want 404", badPath, badRec.Code)
		}
	}
	traversalRec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/admin/family-memory/../agents", "", adminCookie, nil)
	if traversalRec.Code != http.StatusNotFound && traversalRec.Code != http.StatusTemporaryRedirect {
		t.Fatalf("traversal path status = %d, want 404 or 307", traversalRec.Code)
	}

	// 5. disabled モードでは 404 フェイルクローズ。
	disabledHandler, err := NewHandler(HandlerConfig{Auth: config.AuthConfig{Mode: config.AuthModeDisabled}})
	if err != nil {
		t.Fatalf("NewHandler(disabled): %v", err)
	}
	disRec := doAuthRequest(t, disabledHandler, http.MethodGet, "/api/v1/admin/family-memory/items", "", nil, nil)
	if disRec.Code != http.StatusNotFound {
		t.Fatalf("disabled family-memory status = %d, want 404", disRec.Code)
	}

	// 6. 上流未起動（502）・トークン不在（503）で内部URLやトークンを応答・ログへ露出しない。
	closedURL := upstream.URL
	upstream.Close()
	downRec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/admin/family-memory/items", "", adminCookie, nil)
	if downRec.Code != http.StatusBadGateway {
		t.Fatalf("upstream down status = %d, want 502", downRec.Code)
	}
	var errPayload map[string]string
	_ = json.Unmarshal(downRec.Body.Bytes(), &errPayload)
	if strings.Contains(downRec.Body.String(), closedURL) || strings.Contains(downRec.Body.String(), secretToken) {
		t.Fatalf("error body leaked internal URL or token: %s", downRec.Body.String())
	}

	noTokenHandler, _ := NewHandler(HandlerConfig{
		Auth: config.AuthConfig{
			Mode:       config.AuthModePasskey,
			RPID:       "sincro.home.arpa",
			RPName:     "Sincromisor",
			RawOrigins: origin,
			DBPath:     dbPath,
		},
		Store:       store,
		Challenges:  challenges,
		Verifier:    &stubWebAuthnVerifier{},
		FamilyProxy: NewFamilyMemoryProxy(closedURL, "", filepath.Join(t.TempDir(), "missing-token"), nil),
		Logger:      logger,
	})
	noTokRec := doAuthRequest(t, noTokenHandler, http.MethodGet, "/api/v1/admin/family-memory/items", "", adminCookie, nil)
	if noTokRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("missing token status = %d, want 503", noTokRec.Code)
	}

	logs := logBuf.String()
	if strings.Contains(logs, secretToken) || strings.Contains(logs, closedURL) || strings.Contains(logs, adminTok) {
		t.Fatalf("logs leaked secret or internal URL: %s", logs)
	}
}
