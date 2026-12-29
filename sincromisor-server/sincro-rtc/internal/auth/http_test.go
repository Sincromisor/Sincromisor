package auth

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

type stubWebAuthnVerifier struct {
	nextChallenge string
}

type stubCredPayload struct {
	CredentialID string `json:"credential_id"`
	PublicKey    string `json:"public_key"`
	UserHandle   string `json:"user_handle,omitempty"`
	SignCount    uint32 `json:"sign_count,omitempty"`
}

func (s *stubWebAuthnVerifier) BeginRegistration(user User, _ []Passkey) (*protocol.CredentialCreation, *webauthn.SessionData, error) {
	ch := s.nextChallenge
	if ch == "" {
		ch = "SECRET-CHALLENGE-REG"
	}
	return &protocol.CredentialCreation{
		Response: protocol.PublicKeyCredentialCreationOptions{
			Challenge: protocol.URLEncodedBase64(ch),
			User: protocol.UserEntity{
				ID:          []byte(user.UserID),
				DisplayName: user.DisplayName,
			},
		},
	}, &webauthn.SessionData{
		Challenge: ch,
		UserID:    []byte(user.UserID),
	}, nil
}

func (s *stubWebAuthnVerifier) VerifyRegistration(
	user User,
	_ []Passkey,
	_ webauthn.SessionData,
	rawResponse []byte,
) (Passkey, error) {
	var payload stubCredPayload
	if err := json.Unmarshal(rawResponse, &payload); err != nil || payload.CredentialID == "" {
		return Passkey{}, errors.New("invalid stub registration payload")
	}
	pub := payload.PublicKey
	if pub == "" {
		pub = "SECRET-PUBLIC-KEY-BYTES"
	}
	return Passkey{
		CredentialID:   []byte(payload.CredentialID),
		UserID:         user.UserID,
		PublicKey:      []byte(pub),
		SignCount:      payload.SignCount,
		Transports:     []string{"internal"},
		AAGUID:         []byte("aaguid-stub-0001"),
		BackupEligible: true,
		BackupState:    true,
	}, nil
}

func (s *stubWebAuthnVerifier) BeginDiscoverableLogin() (*protocol.CredentialAssertion, *webauthn.SessionData, error) {
	ch := s.nextChallenge
	if ch == "" {
		ch = "SECRET-CHALLENGE-LOGIN"
	}
	return &protocol.CredentialAssertion{
		Response: protocol.PublicKeyCredentialRequestOptions{
			Challenge: protocol.URLEncodedBase64(ch),
		},
	}, &webauthn.SessionData{
		Challenge: ch,
	}, nil
}

func (s *stubWebAuthnVerifier) VerifyDiscoverableLogin(
	lookup func(credentialID, userHandle []byte) (User, []Passkey, error),
	_ webauthn.SessionData,
	rawResponse []byte,
) (User, Passkey, error) {
	var payload stubCredPayload
	if err := json.Unmarshal(rawResponse, &payload); err != nil || payload.CredentialID == "" {
		return User{}, Passkey{}, errors.New("invalid stub login payload")
	}
	user, keys, err := lookup([]byte(payload.CredentialID), []byte(payload.UserHandle))
	if err != nil {
		return User{}, Passkey{}, err
	}
	for _, k := range keys {
		if string(k.CredentialID) == payload.CredentialID {
			k.SignCount = payload.SignCount
			return user, k, nil
		}
	}
	return User{}, Passkey{}, ErrNotFound
}

func newTestPasskeyHandler(t *testing.T, clock *time.Time, origin string) (*Handler, *Store, *bytes.Buffer) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "auth.db")
	store, err := OpenStore(dbPath, func() time.Time { return *clock })
	if err != nil {
		t.Fatalf("OpenStore() error = %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })

	ctx, cancel := context.WithCancel(context.Background())
	challenges := NewChallengeStore(ctx, DefaultChallengeTTL, DefaultChallengeCapacity, func() time.Time { return *clock })
	t.Cleanup(func() {
		cancel()
		challenges.Wait()
	})

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, nil))
	rpID := "sincro.home.arpa"
	if strings.Contains(origin, "localhost") {
		rpID = "localhost"
	}
	cfg := config.AuthConfig{
		Mode:       config.AuthModePasskey,
		RPID:       rpID,
		RPName:     "Sincromisor Test",
		RawOrigins: origin,
		DBPath:     dbPath,
	}
	handler, err := NewHandler(HandlerConfig{
		Auth:       cfg,
		Store:      store,
		Challenges: challenges,
		Verifier:   &stubWebAuthnVerifier{},
		Logger:     logger,
	})
	if err != nil {
		t.Fatalf("NewHandler() error = %v", err)
	}
	return handler, store, &logBuf
}

func doAuthRequest(
	t *testing.T,
	h http.Handler,
	method string,
	path string,
	origin string,
	cookie *http.Cookie,
	body any,
) *httptest.ResponseRecorder {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, reader)
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if method != http.MethodGet {
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		req.Header.Set("Content-Type", "application/json")
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func findSessionCookie(t *testing.T, rec *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	for _, c := range rec.Result().Cookies() {
		if c.Name == SessionCookieName {
			return c
		}
	}
	t.Fatalf("response missing %s cookie", SessionCookieName)
	return nil
}

func TestPasskeyFullAuthAdminAndRedactionFlow(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	origin := "https://sincro.home.arpa"
	handler, store, logBuf := newTestPasskeyHandler(t, &now, origin)

	// 1. 初期状態は未初期化・未認証。
	meRec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/auth/me", "", nil, nil)
	if meRec.Code != http.StatusOK {
		t.Fatalf("GET /me status = %d", meRec.Code)
	}
	var meResp authMeResponse
	if err := json.Unmarshal(meRec.Body.Bytes(), &meResp); err != nil {
		t.Fatalf("decode /me: %v", err)
	}
	if meResp.Mode != "passkey" || meResp.Initialized || meResp.Authenticated {
		t.Fatalf("initial /me = %+v", meResp)
	}

	// 2. ブートストラップトークンによる初回admin登録。
	bootToken, _, err := store.CreateBootstrapInvite(ctx, 15*time.Minute)
	if err != nil {
		t.Fatalf("CreateBootstrapInvite: %v", err)
	}
	regOptRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/register/options", origin, nil, map[string]any{
		"token":        bootToken,
		"display_name": "Parent Admin",
	})
	if regOptRec.Code != http.StatusOK {
		t.Fatalf("register/options status = %d body = %s", regOptRec.Code, regOptRec.Body.String())
	}
	var regOpt struct {
		ChallengeID string `json:"challenge_id"`
	}
	_ = json.Unmarshal(regOptRec.Body.Bytes(), &regOpt)

	regVerRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/register/verify", origin, nil, map[string]any{
		"challenge_id": regOpt.ChallengeID,
		"label":        "Admin Phone",
		"response": stubCredPayload{
			CredentialID: "admin-cred-1",
			PublicKey:    "SECRET-ADMIN-PUBKEY-RAW",
		},
	})
	if regVerRec.Code != http.StatusOK {
		t.Fatalf("register/verify status = %d body = %s", regVerRec.Code, regVerRec.Body.String())
	}
	adminCookie := findSessionCookie(t, regVerRec)
	if !adminCookie.HttpOnly || !adminCookie.Secure || adminCookie.SameSite != http.SameSiteLaxMode || adminCookie.Path != "/" {
		t.Fatalf("unexpected cookie attributes: %+v", adminCookie)
	}

	// 同じブートストラップトークンの再利用は拒否される。
	reuseRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/register/options", origin, nil, map[string]any{
		"token":        bootToken,
		"display_name": "Attacker",
	})
	if reuseRec.Code != http.StatusBadRequest {
		t.Fatalf("reuse bootstrap status = %d, want 400", reuseRec.Code)
	}

	// 3. /me 確認 -> ログアウト -> 再ログイン。
	meRec = doAuthRequest(t, handler, http.MethodGet, "/api/v1/auth/me", "", adminCookie, nil)
	_ = json.Unmarshal(meRec.Body.Bytes(), &meResp)
	if !meResp.Authenticated || !meResp.Initialized || meResp.User == nil || meResp.User.Role != RoleAdmin {
		t.Fatalf("authenticated /me = %+v", meResp)
	}
	adminUserID := meResp.User.UserID

	logoutRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/logout", origin, adminCookie, map[string]any{})
	if logoutRec.Code != http.StatusNoContent {
		t.Fatalf("logout status = %d", logoutRec.Code)
	}
	// 失効済みCookieでのアクセスは401。
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/auth/passkeys", "", adminCookie, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("passkeys after logout status = %d, want 401", rec.Code)
	}

	loginOptRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/login/options", origin, nil, map[string]any{})
	var loginOpt struct {
		ChallengeID string `json:"challenge_id"`
	}
	_ = json.Unmarshal(loginOptRec.Body.Bytes(), &loginOpt)
	loginVerRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/login/verify", origin, nil, map[string]any{
		"challenge_id": loginOpt.ChallengeID,
		"response": stubCredPayload{
			CredentialID: "admin-cred-1",
			UserHandle:   adminUserID,
			SignCount:    2,
		},
	})
	if loginVerRec.Code != http.StatusOK {
		t.Fatalf("login/verify status = %d body = %s", loginVerRec.Code, loginVerRec.Body.String())
	}
	adminCookie = findSessionCookie(t, loginVerRec)

	// 4. 最後のadminの降格と最後のPasskey削除はHTTP 409。
	demoteSelf := doAuthRequest(t, handler, http.MethodPatch, "/api/v1/admin/users/"+adminUserID, origin, adminCookie, map[string]any{
		"role": "member",
	})
	if demoteSelf.Code != http.StatusConflict {
		t.Fatalf("demote last admin status = %d, want 409", demoteSelf.Code)
	}
	encodedCred1 := base64.RawURLEncoding.EncodeToString([]byte("admin-cred-1"))
	delLastKey := doAuthRequest(t, handler, http.MethodDelete, "/api/v1/auth/passkeys/"+encodedCred1, origin, adminCookie, nil)
	if delLastKey.Code != http.StatusConflict {
		t.Fatalf("delete last passkey status = %d, want 409", delLastKey.Code)
	}

	// 5. 管理者がmember招待を発行 -> member登録 -> memberはadmin APIで403。
	invRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/admin/invites", origin, adminCookie, map[string]any{
		"role":              "member",
		"display_name_hint": "Family Member",
	})
	if invRec.Code != http.StatusCreated {
		t.Fatalf("create invite status = %d body = %s", invRec.Code, invRec.Body.String())
	}
	var invResp struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(invRec.Body.Bytes(), &invResp)

	mRegOptRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/register/options", origin, nil, map[string]any{
		"token": invResp.Token,
	})
	var mRegOpt struct {
		ChallengeID string `json:"challenge_id"`
	}
	_ = json.Unmarshal(mRegOptRec.Body.Bytes(), &mRegOpt)
	mRegVerRec := doAuthRequest(t, handler, http.MethodPost, "/api/v1/auth/register/verify", origin, nil, map[string]any{
		"challenge_id": mRegOpt.ChallengeID,
		"label":        "Member Phone",
		"response": stubCredPayload{
			CredentialID: "member-cred-1",
			PublicKey:    "SECRET-MEMBER-PUBKEY-RAW",
		},
	})
	if mRegVerRec.Code != http.StatusOK {
		t.Fatalf("member register/verify status = %d body = %s", mRegVerRec.Code, mRegVerRec.Body.String())
	}
	memberCookie := findSessionCookie(t, mRegVerRec)
	var mVerBody struct {
		User authUserDTO `json:"user"`
	}
	_ = json.Unmarshal(mRegVerRec.Body.Bytes(), &mVerBody)
	memberUserID := mVerBody.User.UserID

	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/admin/users", "", memberCookie, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("member GET /admin/users status = %d, want 403", rec.Code)
	}

	// 6. 管理者がmemberのロールを変更すると既存memberセッションが即時失効する。
	patchMember := doAuthRequest(t, handler, http.MethodPatch, "/api/v1/admin/users/"+memberUserID, origin, adminCookie, map[string]any{
		"role": "guest",
	})
	if patchMember.Code != http.StatusOK {
		t.Fatalf("patch member role status = %d body = %s", patchMember.Code, patchMember.Body.String())
	}
	if rec := doAuthRequest(t, handler, http.MethodGet, "/api/v1/auth/passkeys", "", memberCookie, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("member passkeys after role change status = %d, want 401", rec.Code)
	}

	// 7. 構造化ログにCookie・生トークン・チャレンジ・公開鍵生バイト列が一切含まれないことを確認。
	logs := logBuf.String()
	for _, secret := range []string{
		adminCookie.Value,
		memberCookie.Value,
		bootToken,
		invResp.Token,
		"SECRET-CHALLENGE-REG",
		"SECRET-CHALLENGE-LOGIN",
		"SECRET-ADMIN-PUBKEY-RAW",
		"SECRET-MEMBER-PUBKEY-RAW",
	} {
		if strings.Contains(logs, secret) {
			t.Fatalf("structured log leaked sensitive value %q", secret)
		}
	}
}

func TestCSRFAndDisabledFailClosed(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	origin := "https://sincro.home.arpa"
	handler, _, _ := newTestPasskeyHandler(t, &now, origin)

	// Origin不一致 -> 403
	reqBadOrigin := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login/options", strings.NewReader("{}"))
	reqBadOrigin.Header.Set("Origin", "https://evil.example.test")
	reqBadOrigin.Header.Set("Sec-Fetch-Site", "same-origin")
	reqBadOrigin.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, reqBadOrigin)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("bad origin status = %d, want 403", rec.Code)
	}

	// Sec-Fetch-Site: cross-site -> 403
	reqCrossSite := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login/options", strings.NewReader("{}"))
	reqCrossSite.Header.Set("Origin", origin)
	reqCrossSite.Header.Set("Sec-Fetch-Site", "cross-site")
	reqCrossSite.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, reqCrossSite)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-site status = %d, want 403", rec.Code)
	}

	// Content-Type非JSON -> 415
	reqBadCT := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login/options", strings.NewReader("{}"))
	reqBadCT.Header.Set("Origin", origin)
	reqBadCT.Header.Set("Sec-Fetch-Site", "same-origin")
	reqBadCT.Header.Set("Content-Type", "text/plain")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, reqBadCT)
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("non-json content-type status = %d, want 415", rec.Code)
	}

	// SINCRO_AUTH_MODE=disabled は GET /api/v1/auth/me のみ応答し他を404フェイルクローズ。
	disabledHandler, err := NewHandler(HandlerConfig{
		Auth: config.AuthConfig{Mode: config.AuthModeDisabled},
	})
	if err != nil {
		t.Fatalf("NewHandler(disabled) error = %v", err)
	}
	meRec := httptest.NewRecorder()
	disabledHandler.ServeHTTP(meRec, httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil))
	if meRec.Code != http.StatusOK {
		t.Fatalf("disabled GET /me status = %d, want 200", meRec.Code)
	}
	var meResp authMeResponse
	_ = json.Unmarshal(meRec.Body.Bytes(), &meResp)
	if meResp.Mode != config.AuthModeDisabled || meResp.Authenticated {
		t.Fatalf("disabled /me = %+v", meResp)
	}

	for _, ep := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/v1/auth/login/options"},
		{http.MethodPost, "/api/v1/auth/register/options"},
		{http.MethodGet, "/api/v1/auth/passkeys"},
		{http.MethodGet, "/api/v1/admin/users"},
		{http.MethodPost, "/api/v1/admin/invites"},
	} {
		rec := httptest.NewRecorder()
		disabledHandler.ServeHTTP(rec, httptest.NewRequest(ep.method, ep.path, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("disabled %s %s status = %d, want 404", ep.method, ep.path, rec.Code)
		}
	}
}

func TestGoWebAuthnVerifierProducesOptions(t *testing.T) {
	cfg := config.AuthConfig{
		Mode:       config.AuthModePasskey,
		RPID:       "localhost",
		RPName:     "Sincromisor",
		RawOrigins: "http://localhost:8086",
	}
	if err := cfg.Validate(); err != nil {
		t.Fatalf("cfg.Validate: %v", err)
	}
	verifier, err := NewGoWebAuthnVerifier(cfg)
	if err != nil {
		t.Fatalf("NewGoWebAuthnVerifier: %v", err)
	}
	creation, regSess, err := verifier.BeginRegistration(User{UserID: "01TESTUSER0000000000000000", DisplayName: "Alice"}, nil)
	if err != nil || creation == nil || regSess == nil || regSess.Challenge == "" {
		t.Fatalf("BeginRegistration = %v, %v, %v", creation, regSess, err)
	}
	assertion, loginSess, err := verifier.BeginDiscoverableLogin()
	if err != nil || assertion == nil || loginSess == nil || loginSess.Challenge == "" {
		t.Fatalf("BeginDiscoverableLogin = %v, %v, %v", assertion, loginSess, err)
	}
}
