package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strings"
)

const (
	// AuthModeDisabled は既定の無認証ローカル構成を表す。
	AuthModeDisabled = "disabled"
	// AuthModePasskey はWebAuthn Passkey認証とロール認可を有効にする構成を表す。
	AuthModePasskey = "passkey"
	// DefaultAuthMode は認証機能の既定モードである。
	DefaultAuthMode = AuthModeDisabled
	// DefaultAuthRPName はWebAuthn登録プロンプトに表示する既定のサービス名である。
	DefaultAuthRPName = "Sincromisor"
	// DefaultAuthDBPath は認証SQLiteデータベースの既定保存先パスである。
	DefaultAuthDBPath = "/var/lib/sincromisor/auth/auth.db"
	// DefaultAuthAgentServerURL は管理者家族記憶プロキシの既定転送先URLである。
	DefaultAuthAgentServerURL = "http://agent-server:4111"
	// DefaultAgentAdminTokenFile はCompose初期化コンテナが生成する内部管理者トークンの既定パスである。
	DefaultAgentAdminTokenFile = "/run/sincromisor-auth/token"
)

// AuthConfig はsincro-rtcのPasskey認証・セッション管理に関する起動時設定を保持する。
//
// Modeがdisabledのときは追加設定やDB初期化を要求しない。
// ModeがpasskeyのときはWebAuthnのRP IDとOrigin境界を起動時に厳格検証する。
type AuthConfig struct {
	// Mode は認証動作モード（"disabled" または "passkey"）である。
	Mode string
	// RPID はWebAuthn Relying Party ID（DNSホスト名またはlocalhost、IP不可）である。
	RPID string
	// RPName はPasskey登録時にブラウザーへ提示するRelying Party表示名である。
	RPName string
	// RawOrigins はカンマ区切りの許可Origin設定文字列（フラグ受け口）である。
	RawOrigins string
	// Origins は正規化・検証済みの許可Origin一覧（scheme://host[:port]）である。
	Origins []string
	// DBPath は認証状態（ユーザー・Passkey・セッション・招待）を保存するSQLiteファイルパスである。
	DBPath string
	// AgentServerURL は管理者向け家族記憶APIを中継する内部agent-serverのベースURLである。
	AgentServerURL string
	// AgentAdminToken はagent-server管理者API呼び出し用のBearerトークン（環境変数指定時）である。
	AgentAdminToken string
	// AgentAdminTokenFile はAgentAdminToken未指定時にトークンを読み取るファイルパスである。
	AgentAdminTokenFile string
}

// ValidationError は環境値・URL・パス等を含まない固定の診断理由コードと元エラーを結び付ける。
// 起動ログではCodeのみを公開し、入力値や秘密情報の露出を避けつつ原因を特定できるようにする。
type ValidationError struct {
	Code string
	Err  error
}

// Error は診断理由コードを含むエラー文字列を返す。
func (e *ValidationError) Error() string { return e.Err.Error() }

// Unwrap は元のエラーを返す。
func (e *ValidationError) Unwrap() error { return e.Err }

// ValidationCode はエラー連鎖に含まれる最初の固定診断理由コードを返す。
func ValidationCode(err error) string {
	var target *ValidationError
	if errors.As(err, &target) {
		return target.Code
	}
	return ""
}

// FirstValidAuthOrigin はカンマ区切りOrigin一覧から先頭の正規化済みhttp(s)オリジンを返す。
// 値が存在しないかURL構文を満たさない場合は空文字を返す。
func FirstValidAuthOrigin(raw string) string {
	for _, part := range strings.Split(raw, ",") {
		candidate := strings.TrimSpace(part)
		if candidate == "" {
			continue
		}
		parsed, err := url.Parse(candidate)
		if err != nil {
			continue
		}
		scheme := strings.ToLower(parsed.Scheme)
		host := strings.ToLower(parsed.Hostname())
		if (scheme != "http" && scheme != "https") || host == "" || parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
			continue
		}
		normalized := scheme + "://" + host
		if port := parsed.Port(); port != "" {
			normalized += ":" + port
		}
		return normalized
	}
	return ""
}

// Validate は認証設定の整合性とWebAuthnのセキュリティ要件を検証し、Originsを正規化する。
func (c *AuthConfig) Validate() error {
	mode := strings.TrimSpace(c.Mode)
	if mode == "" {
		mode = DefaultAuthMode
	}
	c.Mode = mode
	if mode != AuthModeDisabled && mode != AuthModePasskey {
		return &FlagError{
			Name: "auth-mode",
			Err:  &ValidationError{Code: "invalid_auth_mode", Err: errors.New("auth-mode must be disabled or passkey")},
		}
	}
	if strings.TrimSpace(c.DBPath) == "" {
		c.DBPath = DefaultAuthDBPath
	} else {
		c.DBPath = strings.TrimSpace(c.DBPath)
	}
	if strings.TrimSpace(c.RPName) == "" {
		c.RPName = DefaultAuthRPName
	} else {
		c.RPName = strings.TrimSpace(c.RPName)
	}
	if strings.TrimSpace(c.AgentServerURL) == "" {
		c.AgentServerURL = DefaultAuthAgentServerURL
	} else {
		normalizedURL, err := validateAgentServerURL(strings.TrimSpace(c.AgentServerURL))
		if err != nil {
			return &FlagError{Name: "auth-agent-server-url", Err: err}
		}
		c.AgentServerURL = normalizedURL
	}
	c.AgentAdminToken = strings.TrimSpace(c.AgentAdminToken)
	if strings.TrimSpace(c.AgentAdminTokenFile) == "" {
		c.AgentAdminTokenFile = DefaultAgentAdminTokenFile
	} else {
		c.AgentAdminTokenFile = strings.TrimSpace(c.AgentAdminTokenFile)
	}
	if mode == AuthModeDisabled {
		c.Origins = nil
		return nil
	}
	return c.validatePasskey()
}

// HasHTTPSOrigin は許可Originにhttpsスキームが含まれるかを返す。
// セッションCookieへSecure属性を付与すべきか判断する基準として使う。
func (c AuthConfig) HasHTTPSOrigin() bool {
	for _, origin := range c.Origins {
		if strings.HasPrefix(origin, "https://") {
			return true
		}
	}
	return false
}

func (c *AuthConfig) validatePasskey() error {
	rpID := strings.ToLower(strings.TrimSpace(c.RPID))
	if err := validateAuthRPID(rpID); err != nil {
		return &FlagError{Name: "auth-rp-id", Err: err}
	}
	c.RPID = rpID

	origins, err := parseAuthOrigins(c.RawOrigins, rpID)
	if err != nil {
		return &FlagError{Name: "auth-origins", Err: err}
	}
	c.Origins = origins

	if c.DBPath == "" {
		return &FlagError{Name: "auth-db-path", Err: &ValidationError{Code: "auth_db_path_required", Err: errors.New("auth-db-path is required in passkey mode")}}
	}
	return nil
}

func validateAuthRPID(rpID string) error {
	if rpID == "" {
		return &ValidationError{Code: "auth_rp_id_required", Err: errors.New("auth-rp-id is required in passkey mode")}
	}
	if strings.ContainsAny(rpID, " \t\r\n/?#:@[]") {
		return &ValidationError{Code: "auth_rp_id_invalid_format", Err: errors.New("auth-rp-id must be a hostname without scheme, port, or path")}
	}
	if net.ParseIP(rpID) != nil {
		return &ValidationError{Code: "auth_rp_id_ip_not_allowed", Err: errors.New("auth-rp-id must not be an IP literal")}
	}
	if err := validateDNSName(rpID); err != nil {
		return &ValidationError{Code: "auth_rp_id_invalid_dns", Err: err}
	}
	return nil
}

func parseAuthOrigins(raw string, rpID string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, &ValidationError{Code: "auth_origins_required", Err: errors.New("auth-origins is required in passkey mode")}
	}
	parts := strings.Split(raw, ",")
	seen := make(map[string]struct{}, len(parts))
	origins := make([]string, 0, len(parts))
	for _, part := range parts {
		candidate := strings.TrimSpace(part)
		if candidate == "" {
			return nil, &ValidationError{Code: "auth_origins_empty_entry", Err: errors.New("auth-origins must not contain empty entries")}
		}
		normalized, err := validateAuthOrigin(candidate, rpID)
		if err != nil {
			return nil, err
		}
		if _, dup := seen[normalized]; dup {
			continue
		}
		seen[normalized] = struct{}{}
		origins = append(origins, normalized)
	}
	if len(origins) == 0 {
		return nil, &ValidationError{Code: "auth_origins_required", Err: errors.New("auth-origins must contain at least one origin")}
	}
	return origins, nil
}

func validateAuthOrigin(raw string, rpID string) (string, error) {
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", &ValidationError{Code: "auth_origins_invalid_url", Err: fmt.Errorf("invalid origin URL: %w", err)}
	}
	if parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", &ValidationError{Code: "auth_origins_extra_components", Err: errors.New("origin must contain only scheme, host, and optional port")}
	}
	scheme := strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Hostname())
	if host == "" {
		return "", &ValidationError{Code: "auth_origins_host_required", Err: errors.New("origin host is required")}
	}
	if net.ParseIP(host) != nil {
		return "", &ValidationError{Code: "auth_origins_ip_not_allowed", Err: errors.New("origin host must not be an IP literal")}
	}
	if err := validateDNSName(host); err != nil {
		return "", &ValidationError{Code: "auth_origins_invalid_dns", Err: fmt.Errorf("origin host: %w", err)}
	}
	switch scheme {
	case "https":
	case "http":
		// WebAuthn仕様上、非HTTPSのSecure Contextはlocalhostのみ許容される。
		if host != "localhost" {
			return "", &ValidationError{Code: "auth_origins_http_only_localhost", Err: errors.New("http origin is only allowed for localhost")}
		}
	default:
		return "", &ValidationError{Code: "auth_origins_invalid_scheme", Err: errors.New("origin scheme must be https (or http for localhost)")}
	}
	if !originHostMatchesRPID(host, rpID) {
		return "", &ValidationError{Code: "auth_origins_rpid_mismatch", Err: errors.New("origin host does not match auth-rp-id")}
	}
	normalized := scheme + "://" + host
	if port := parsed.Port(); port != "" {
		normalized += ":" + port
	}
	return normalized, nil
}

func originHostMatchesRPID(host string, rpID string) bool {
	if host == rpID {
		return true
	}
	if rpID == "localhost" {
		return false
	}
	return strings.HasSuffix(host, "."+rpID)
}

func validateDNSName(name string) error {
	if strings.HasSuffix(name, ".") {
		return errors.New("hostname must not have a trailing dot")
	}
	for _, label := range strings.Split(name, ".") {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return errors.New("hostname has an invalid DNS label")
		}
		for _, ch := range label {
			if (ch < 'a' || ch > 'z') && (ch < '0' || ch > '9') && ch != '-' {
				return errors.New("hostname has an invalid DNS character")
			}
		}
	}
	return nil
}

func validateAgentServerURL(raw string) (string, error) {
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", &ValidationError{Code: "auth_agent_server_url_invalid", Err: fmt.Errorf("invalid agent server URL: %w", err)}
	}
	scheme := strings.ToLower(parsed.Scheme)
	if (scheme != "http" && scheme != "https") || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", &ValidationError{Code: "auth_agent_server_url_invalid", Err: errors.New("auth-agent-server-url must be a valid http(s) base URL")}
	}
	return strings.TrimRight(parsed.String(), "/"), nil
}

// authEnvArgs は明示的なCLIフラグより低い優先順位で環境変数から認証設定を補う。
func authEnvArgs(cli []string) []string {
	var args []string
	pairs := [][2]string{
		{"SINCRO_AUTH_MODE", "auth-mode"},
		{"SINCRO_AUTH_RP_ID", "auth-rp-id"},
		{"SINCRO_AUTH_RP_NAME", "auth-rp-name"},
		{"SINCRO_AUTH_ORIGINS", "auth-origins"},
		{"SINCRO_AUTH_DB_PATH", "auth-db-path"},
		{"SINCRO_AUTH_AGENT_SERVER_URL", "auth-agent-server-url"},
		{"SINCRO_AGENT_ADMIN_TOKEN", "auth-agent-admin-token"},
		{"SINCRO_AGENT_ADMIN_TOKEN_FILE", "auth-agent-admin-token-file"},
	}
	for _, pair := range pairs {
		explicit := false
		for _, arg := range cli {
			key, _, _ := strings.Cut(strings.TrimLeft(arg, "-"), "=")
			if strings.HasPrefix(arg, "-") && key == pair[1] {
				explicit = true
				break
			}
		}
		if value, ok := os.LookupEnv(pair[0]); ok && value != "" && !explicit {
			args = append(args, "--"+pair[1]+"="+value)
		}
	}
	return args
}
