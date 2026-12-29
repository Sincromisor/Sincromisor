package auth

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const (
	familyMemoryPrefix        = AdminAPIPrefix + "family-memory/"
	upstreamFamilyMemoryBase  = "/api/sincro/family-memory/"
	maxFamilyMemoryProxyBytes = 32 << 10
	familyMemoryProxyTimeout  = 15 * time.Second
)

// FamilyMemoryProxy はadminロール検証済み要求だけをagent-serverの許可済み家族記憶APIへ中継する。
//
// ブラウザーのCookieや任意ヘッダーは一切転送せず、内部設定のBearerトークン・X-Sincro-Speaker-Role・
// X-Sincro-Admin-User-Idのみを付与する。トークンや内部URLは応答およびログへ露出しない。
type FamilyMemoryProxy struct {
	baseURL    string
	token      string
	tokenFile  string
	httpClient *http.Client
}

// NewFamilyMemoryProxy は内部agent-server向けの許可パス限定プロキシを構築する。
// chatプロファイル未起動でもsincro-rtc単体起動を妨げないよう、接続やトークン存在検証は要求時に行う。
func NewFamilyMemoryProxy(baseURL, token, tokenFile string, client *http.Client) *FamilyMemoryProxy {
	if client == nil {
		client = &http.Client{
			Timeout: familyMemoryProxyTimeout,
			// リダイレクト先へのBearerトークン流出を防ぐため自動追従を禁止する。
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	return &FamilyMemoryProxy{
		baseURL:    strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		token:      strings.TrimSpace(token),
		tokenFile:  strings.TrimSpace(tokenFile),
		httpClient: client,
	}
}

func (p *FamilyMemoryProxy) resolveToken() (string, error) {
	if p.token != "" {
		return p.token, nil
	}
	if p.tokenFile == "" {
		return "", errors.New("agent admin token is not configured")
	}
	raw, err := os.ReadFile(p.tokenFile)
	if err != nil {
		return "", err
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return "", errors.New("agent admin token file is empty")
	}
	return trimmed, nil
}

// validateFamilyMemoryRoute は許可済みパス（/items, /items/:id, /members, /members/:userId）と許可メソッドだけを許容する。
func validateFamilyMemoryRoute(method, rawSubpath string) (string, int, string) {
	if rawSubpath == "" || strings.Contains(rawSubpath, "\\") || strings.Contains(rawSubpath, "..") {
		return "", http.StatusNotFound, "Family memory endpoint not found."
	}
	parts := strings.Split(rawSubpath, "/")
	switch {
	case len(parts) == 1 && parts[0] == "items":
		if method != http.MethodGet && method != http.MethodPost {
			return "", http.StatusMethodNotAllowed, "Method not allowed."
		}
		return "items", 0, ""
	case len(parts) == 2 && parts[0] == "items" && parts[1] != "":
		if method != http.MethodPatch && method != http.MethodDelete {
			return "", http.StatusMethodNotAllowed, "Method not allowed."
		}
		return "items/" + url.PathEscape(parts[1]), 0, ""
	case len(parts) == 1 && parts[0] == "members":
		if method != http.MethodGet {
			return "", http.StatusMethodNotAllowed, "Method not allowed."
		}
		return "members", 0, ""
	case len(parts) == 2 && parts[0] == "members" && parts[1] != "":
		if method != http.MethodPut && method != http.MethodDelete {
			return "", http.StatusMethodNotAllowed, "Method not allowed."
		}
		return "members/" + url.PathEscape(parts[1]), 0, ""
	default:
		return "", http.StatusNotFound, "Family memory endpoint not found."
	}
}

func (h *Handler) handleAdminFamilyMemory(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		if status, msg := h.ValidateCSRF(r); status != 0 {
			writeJSONError(w, status, msg)
			return
		}
	}
	actor, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	subpath := strings.TrimPrefix(r.URL.Path, familyMemoryPrefix)
	upstreamPath, status, msg := validateFamilyMemoryRoute(r.Method, subpath)
	if status != 0 {
		h.logAuthEvent("admin_proxy", "failed", actor.UserID, "", status)
		writeJSONError(w, status, msg)
		return
	}
	if h.familyProxy == nil || h.familyProxy.baseURL == "" {
		h.logAuthEvent("admin_proxy", "failed", actor.UserID, "", http.StatusServiceUnavailable)
		writeJSONError(w, http.StatusServiceUnavailable, "Family memory service is unavailable.")
		return
	}
	token, err := h.familyProxy.resolveToken()
	if err != nil {
		h.logAuthEvent("admin_proxy", "failed", actor.UserID, "", http.StatusServiceUnavailable)
		writeJSONError(w, http.StatusServiceUnavailable, "Family memory service is not configured.")
		return
	}

	var bodyReader io.Reader
	if r.Method == http.MethodPost || r.Method == http.MethodPatch || r.Method == http.MethodPut {
		limited := http.MaxBytesReader(w, r.Body, maxFamilyMemoryProxyBytes)
		bodyBytes, readErr := io.ReadAll(limited)
		if readErr != nil {
			var maxErr *http.MaxBytesError
			if errors.As(readErr, &maxErr) {
				h.logAuthEvent("admin_proxy", "failed", actor.UserID, "", http.StatusRequestEntityTooLarge)
				writeJSONError(w, http.StatusRequestEntityTooLarge, "Request body too large.")
				return
			}
			h.logAuthEvent("admin_proxy", "failed", actor.UserID, "", http.StatusBadRequest)
			writeJSONError(w, http.StatusBadRequest, "Failed to read request body.")
			return
		}
		bodyReader = bytes.NewReader(bodyBytes)
	}

	targetURL := h.familyProxy.baseURL + upstreamFamilyMemoryBase + upstreamPath
	if r.URL.RawQuery != "" && (r.Method == http.MethodGet || r.Method == http.MethodDelete) {
		targetURL += "?" + r.URL.RawQuery
	}
	upReq, err := http.NewRequestWithContext(r.Context(), r.Method, targetURL, bodyReader)
	if err != nil {
		h.logAuthEvent("admin_proxy", "failed", actor.UserID, "", http.StatusInternalServerError)
		writeJSONError(w, http.StatusInternalServerError, "Failed to construct upstream request.")
		return
	}
	upReq.Header.Set("Authorization", "Bearer "+token)
	upReq.Header.Set("X-Sincro-Speaker-Role", string(RoleAdmin))
	upReq.Header.Set("X-Sincro-Admin-User-Id", actor.UserID)
	upReq.Header.Set("Accept", "application/json")
	if bodyReader != nil {
		upReq.Header.Set("Content-Type", "application/json")
	}

	resp, err := h.familyProxy.httpClient.Do(upReq)
	if err != nil {
		h.logAuthEvent("admin_proxy", "failed", actor.UserID, "", http.StatusBadGateway)
		writeJSONError(w, http.StatusBadGateway, "Family memory service is unavailable.")
		return
	}
	defer func() { _ = resp.Body.Close() }()

	// 応答本文を有限サイズで中継し、内部ヘッダーやトークン情報は転送しない。
	respBody, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		h.logAuthEvent("admin_proxy", "failed", actor.UserID, "", http.StatusBadGateway)
		writeJSONError(w, http.StatusBadGateway, "Failed to read upstream response.")
		return
	}
	outcome := "success"
	if resp.StatusCode >= 400 {
		outcome = "failed"
	}
	h.logAuthEvent("admin_proxy", outcome, actor.UserID, "", resp.StatusCode)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(respBody)
}
