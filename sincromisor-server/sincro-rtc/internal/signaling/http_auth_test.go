package signaling

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/auth"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/rtc"
)

type stubSignalingAuthenticator struct {
	mode          string
	allowedOrigin string
	usersByToken  map[string]auth.User
}

func (a *stubSignalingAuthenticator) Mode() string { return a.mode }

func (a *stubSignalingAuthenticator) AuthenticateRequest(r *http.Request) (auth.User, error) {
	cookie, err := r.Cookie(auth.SessionCookieName)
	if err != nil {
		return auth.User{}, auth.ErrSessionInvalid
	}
	user, ok := a.usersByToken[cookie.Value]
	if !ok {
		return auth.User{}, auth.ErrSessionInvalid
	}
	return user, nil
}

func (a *stubSignalingAuthenticator) ValidateCSRF(r *http.Request) (int, string) {
	if a.allowedOrigin != "" && r.Header.Get("Origin") != a.allowedOrigin {
		return http.StatusForbidden, "Invalid request origin."
	}
	if sec := r.Header.Get("Sec-Fetch-Site"); sec != "" && sec != "same-origin" {
		return http.StatusForbidden, "Cross-site request rejected."
	}
	return 0, ""
}

type ownershipFakeSessions struct {
	fakeSessions
	owners map[string]rtc.SessionOwner
}

func (f *ownershipFakeSessions) Create(ctx context.Context, offer rtc.Offer) (rtc.Answer, error) {
	answer, err := f.fakeSessions.Create(ctx, offer)
	if err == nil {
		if f.owners == nil {
			f.owners = make(map[string]rtc.SessionOwner)
		}
		f.owners[answer.SessionID] = offer.Owner
	}
	return answer, err
}

func (f *ownershipFakeSessions) Update(ctx context.Context, update rtc.UpdateOffer) (rtc.Answer, error) {
	if owner, ok := f.owners[update.SessionID]; ok && update.OwnerUserID != "" && owner.UserID != update.OwnerUserID {
		return rtc.Answer{}, rtc.ErrSessionForbidden
	}
	return f.fakeSessions.Update(ctx, update)
}

func (f *ownershipFakeSessions) AddCandidateForOwner(sessionID, ownerUserID string, revision uint64, candidate *rtc.Candidate) (bool, error) {
	if owner, ok := f.owners[sessionID]; ok && ownerUserID != "" && owner.UserID != ownerUserID {
		return false, rtc.ErrSessionForbidden
	}
	return f.fakeSessions.AddCandidateForOwner(sessionID, ownerUserID, revision, candidate)
}

func doSignalingAuthRequest(
	handler http.Handler,
	method, path, origin, sessionToken, body string,
) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if origin != "" {
		req.Header.Set("Origin", origin)
		req.Header.Set("Sec-Fetch-Site", "same-origin")
	}
	if sessionToken != "" {
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: sessionToken})
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func TestSignalingPasskeyAuthModeRolesAndSessionOwnership(t *testing.T) {
	origin := "https://sincro.home.arpa"
	sessionID := "01K1AF2Y0H0000000000000001"
	reqID := "8e0e18a9-243b-4c72-8e97-a1b103854e42"
	sessions := &ownershipFakeSessions{
		fakeSessions: fakeSessions{
			answer:       rtc.Answer{SDP: "v=0-ans", Type: "answer", SessionID: sessionID, Revision: 1},
			updateAnswer: rtc.Answer{SDP: "v=0-ans2", Type: "answer", SessionID: sessionID, Revision: 2},
		},
	}
	authStub := &stubSignalingAuthenticator{
		mode:          config.AuthModePasskey,
		allowedOrigin: origin,
		usersByToken: map[string]auth.User{
			"admin-tok":  {UserID: "user-admin", DisplayName: "Admin", Role: auth.RoleAdmin},
			"member-tok": {UserID: "user-member", DisplayName: "Member", Role: auth.RoleMember},
			"other-tok":  {UserID: "user-other", DisplayName: "Other", Role: auth.RoleMember},
		},
	}
	server := newTestServerWithTimeout(t, sessions, "", time.Second, Options{
		Authenticator: authStub,
	})
	handler := server.Handler()

	// 1. config.json は authMode: "passkey" を返す。
	cfgRec := performRequest(handler, http.MethodGet, configPath, "")
	if cfgRec.Code != http.StatusOK {
		t.Fatalf("config status = %d", cfgRec.Code)
	}
	var cfg configResponse
	decodeResponse(t, cfgRec, &cfg)
	if cfg.AuthMode != config.AuthModePasskey {
		t.Fatalf("config.AuthMode = %q, want %q", cfg.AuthMode, config.AuthModePasskey)
	}

	initialBody := `{"sdp":"v=0","type":"offer","talk_mode":"chat","offer_request_id":"` + reqID + `","offer_revision":1}`

	// 2. 未認証の Offer / Candidate は 401。
	if rec := doSignalingAuthRequest(handler, http.MethodPost, offerPath, origin, "", initialBody); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth offer status = %d, want 401", rec.Code)
	}
	candBody := `{"session_id":"` + sessionID + `","offer_revision":1,"candidate":null}`
	if rec := doSignalingAuthRequest(handler, http.MethodPost, candidatePath, origin, "", candBody); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth candidate status = %d, want 401", rec.Code)
	}

	// 3. ブラウザー自己申告の user_id / role は未知フィールドとして HTTP 400。
	spoofBody := `{"sdp":"v=0","type":"offer","talk_mode":"chat","offer_request_id":"` + reqID + `","offer_revision":1,"user_id":"user-admin","role":"admin"}`
	if rec := doSignalingAuthRequest(handler, http.MethodPost, offerPath, origin, "member-tok", spoofBody); rec.Code != http.StatusBadRequest {
		t.Fatalf("spoofed offer status = %d, want 400", rec.Code)
	}

	// 4. 非 admin の echo / playback は HTTP 403。
	echoBody := `{"sdp":"v=0","type":"offer","talk_mode":"echo","offer_request_id":"11111111-1111-4111-8111-111111111111","offer_revision":1}`
	if rec := doSignalingAuthRequest(handler, http.MethodPost, offerPath, origin, "member-tok", echoBody); rec.Code != http.StatusForbidden {
		t.Fatalf("member echo status = %d, want 403", rec.Code)
	}
	playbackBody := `{"sdp":"v=0","type":"offer","talk_mode":"playback","offer_request_id":"22222222-2222-4222-8222-222222222222","offer_revision":1}`
	if rec := doSignalingAuthRequest(handler, http.MethodPost, offerPath, origin, "member-tok", playbackBody); rec.Code != http.StatusForbidden {
		t.Fatalf("member playback status = %d, want 403", rec.Code)
	}

	// 5. member の chat Offer は受理され、所有者情報が固定される。
	if rec := doSignalingAuthRequest(handler, http.MethodPost, offerPath, origin, "member-tok", initialBody); rec.Code != http.StatusOK {
		t.Fatalf("member chat offer status = %d body = %s", rec.Code, rec.Body.String())
	}
	if sessions.lastOffer.Owner.UserID != "user-member" || sessions.lastOffer.Owner.DisplayName != "Member" || sessions.lastOffer.Owner.Role != "member" {
		t.Fatalf("recorded owner = %+v", sessions.lastOffer.Owner)
	}

	// 6. 別ユーザーによる更新 Offer / Candidate は HTTP 403。
	updateBody := `{"sdp":"v=0-upd","type":"offer","talk_mode":"chat","session_id":"` + sessionID + `","offer_request_id":"` + reqID + `","offer_revision":2}`
	if rec := doSignalingAuthRequest(handler, http.MethodPost, offerPath, origin, "other-tok", updateBody); rec.Code != http.StatusForbidden {
		t.Fatalf("other user update offer status = %d, want 403", rec.Code)
	}
	if rec := doSignalingAuthRequest(handler, http.MethodPost, candidatePath, origin, "other-tok", candBody); rec.Code != http.StatusForbidden {
		t.Fatalf("other user candidate status = %d, want 403", rec.Code)
	}

	// 7. 本人による更新 Offer / Candidate は正常継続する。
	if rec := doSignalingAuthRequest(handler, http.MethodPost, offerPath, origin, "member-tok", updateBody); rec.Code != http.StatusOK {
		t.Fatalf("owner update offer status = %d body = %s", rec.Code, rec.Body.String())
	}
	if rec := doSignalingAuthRequest(handler, http.MethodPost, candidatePath, origin, "member-tok", candBody); rec.Code != http.StatusOK {
		t.Fatalf("owner candidate status = %d body = %s", rec.Code, rec.Body.String())
	}

	// 8. admin は echo 診断モードを実行できる。
	if rec := doSignalingAuthRequest(handler, http.MethodPost, offerPath, origin, "admin-tok", echoBody); rec.Code != http.StatusOK {
		t.Fatalf("admin echo status = %d body = %s", rec.Code, rec.Body.String())
	}

	// 9. diagnostics は認証不要のまま維持される。
	diagReq := httptest.NewRequest(
		http.MethodPost,
		diagnosticsPath,
		strings.NewReader(`{"client_id":"ab36ef90-fcf8-44b9-9b15-a1e198ca50fd","dropped":0,"failures":0,"events":[{"event":"rtc","reason":"ready","client_time":"2026-12-28T00:00:00Z","count":1}]}`),
	)
	diagReq.Host = "sincro.home.arpa"
	diagReq.Header.Set("X-Forwarded-Proto", "https")
	diagReq.Header.Set("Origin", "https://sincro.home.arpa")
	diagReq.Header.Set("Sec-Fetch-Site", "same-origin")
	diagReq.Header.Set("Content-Type", "application/json")
	diagRec := httptest.NewRecorder()
	handler.ServeHTTP(diagRec, diagReq)
	if diagRec.Code != http.StatusNoContent {
		t.Fatalf("unauthenticated diagnostics status = %d, want 204", diagRec.Code)
	}
}

func TestSignalingDisabledModePreservesLocalDefaultOwner(t *testing.T) {
	sessions := &fakeSessions{
		answer: rtc.Answer{SDP: "v=0-ans", Type: "answer", SessionID: "01K1AF2Y0H0000000000000001", Revision: 1},
	}
	server := newTestServer(t, sessions, "")
	handler := server.Handler()

	cfgRec := performRequest(handler, http.MethodGet, configPath, "")
	var cfg configResponse
	decodeResponse(t, cfgRec, &cfg)
	if cfg.AuthMode != config.AuthModeDisabled {
		t.Fatalf("disabled config.AuthMode = %q, want %q", cfg.AuthMode, config.AuthModeDisabled)
	}

	offerBody := `{"sdp":"v=0","type":"offer","talk_mode":"chat","offer_request_id":"8e0e18a9-243b-4c72-8e97-a1b103854e42","offer_revision":1}`
	rec := performRequest(handler, http.MethodPost, offerPath, offerBody)
	if rec.Code != http.StatusOK {
		t.Fatalf("disabled offer status = %d", rec.Code)
	}
	if sessions.lastOffer.Owner != rtc.DefaultLocalOwner {
		t.Fatalf("disabled offer owner = %+v, want %+v", sessions.lastOffer.Owner, rtc.DefaultLocalOwner)
	}
	var raw map[string]any
	_ = json.Unmarshal(cfgRec.Body.Bytes(), &raw)
	if raw["authMode"] != "disabled" {
		t.Fatalf("raw authMode = %v, want disabled", raw["authMode"])
	}
}
