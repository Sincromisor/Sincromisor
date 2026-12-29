package config

import (
	"errors"
	"slices"
	"testing"
)

func TestLoadAuthDefaultsDisabled(t *testing.T) {
	t.Setenv("SINCRO_AUTH_MODE", "")
	t.Setenv("SINCRO_AUTH_RP_ID", "")
	t.Setenv("SINCRO_AUTH_RP_NAME", "")
	t.Setenv("SINCRO_AUTH_ORIGINS", "")
	t.Setenv("SINCRO_AUTH_DB_PATH", "")

	cfg, err := Load(append([]string{"--frontend-dir", t.TempDir()}, networkArgs(t)...))
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.Auth.Mode != AuthModeDisabled {
		t.Errorf("Auth.Mode = %q, want %q", cfg.Auth.Mode, AuthModeDisabled)
	}
	if cfg.Auth.RPName != DefaultAuthRPName {
		t.Errorf("Auth.RPName = %q, want %q", cfg.Auth.RPName, DefaultAuthRPName)
	}
	if cfg.Auth.DBPath != DefaultAuthDBPath {
		t.Errorf("Auth.DBPath = %q, want %q", cfg.Auth.DBPath, DefaultAuthDBPath)
	}
	if len(cfg.Auth.Origins) != 0 {
		t.Errorf("Auth.Origins = %v, want empty", cfg.Auth.Origins)
	}
}

func TestLoadAuthPasskeyValidConfigurations(t *testing.T) {
	tests := []struct {
		name           string
		args           []string
		wantRPID       string
		wantRPName     string
		wantOrigins    []string
		wantHasHTTPS   bool
		wantCustomPath string
	}{
		{
			name: "localhost http for local development",
			args: []string{
				"--auth-mode", "passkey",
				"--auth-rp-id", "localhost",
				"--auth-origins", "http://localhost:8086",
			},
			wantRPID:     "localhost",
			wantRPName:   DefaultAuthRPName,
			wantOrigins:  []string{"http://localhost:8086"},
			wantHasHTTPS: false,
		},
		{
			name: "https domain with subdomain and deduplication",
			args: []string{
				"--auth-mode", "passkey",
				"--auth-rp-id", "Home.Arpa",
				"--auth-rp-name", "Family Sincromisor",
				"--auth-origins", "https://sincro.home.arpa, https://home.arpa:8443, https://sincro.home.arpa",
				"--auth-db-path", "/tmp/sincro-auth-test.db",
			},
			wantRPID:       "home.arpa",
			wantRPName:     "Family Sincromisor",
			wantOrigins:    []string{"https://sincro.home.arpa", "https://home.arpa:8443"},
			wantHasHTTPS:   true,
			wantCustomPath: "/tmp/sincro-auth-test.db",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			args := append([]string{"--frontend-dir", t.TempDir()}, networkArgs(t)...)
			args = append(args, test.args...)
			cfg, err := Load(args)
			if err != nil {
				t.Fatalf("Load() error = %v", err)
			}
			if cfg.Auth.Mode != AuthModePasskey {
				t.Errorf("Auth.Mode = %q, want %q", cfg.Auth.Mode, AuthModePasskey)
			}
			if cfg.Auth.RPID != test.wantRPID {
				t.Errorf("Auth.RPID = %q, want %q", cfg.Auth.RPID, test.wantRPID)
			}
			if cfg.Auth.RPName != test.wantRPName {
				t.Errorf("Auth.RPName = %q, want %q", cfg.Auth.RPName, test.wantRPName)
			}
			if !slices.Equal(cfg.Auth.Origins, test.wantOrigins) {
				t.Errorf("Auth.Origins = %v, want %v", cfg.Auth.Origins, test.wantOrigins)
			}
			if cfg.Auth.HasHTTPSOrigin() != test.wantHasHTTPS {
				t.Errorf("HasHTTPSOrigin() = %v, want %v", cfg.Auth.HasHTTPSOrigin(), test.wantHasHTTPS)
			}
			if test.wantCustomPath != "" && cfg.Auth.DBPath != test.wantCustomPath {
				t.Errorf("Auth.DBPath = %q, want %q", cfg.Auth.DBPath, test.wantCustomPath)
			}
		})
	}
}

func TestLoadAuthEnvAndCLIOverride(t *testing.T) {
	t.Setenv("SINCRO_AUTH_MODE", "passkey")
	t.Setenv("SINCRO_AUTH_RP_ID", "sincro.home.arpa")
	t.Setenv("SINCRO_AUTH_RP_NAME", "Env RP")
	t.Setenv("SINCRO_AUTH_ORIGINS", "https://sincro.home.arpa")
	t.Setenv("SINCRO_AUTH_DB_PATH", "/tmp/env-auth.db")

	args := append([]string{"--frontend-dir", t.TempDir()}, networkArgs(t)...)
	cfg, err := Load(args)
	if err != nil {
		t.Fatalf("Load() from env error = %v", err)
	}
	if cfg.Auth.Mode != AuthModePasskey || cfg.Auth.RPID != "sincro.home.arpa" || cfg.Auth.RPName != "Env RP" || cfg.Auth.DBPath != "/tmp/env-auth.db" {
		t.Fatalf("env Auth = %+v", cfg.Auth)
	}

	// 明示CLIフラグは環境変数より優先される。
	overrideArgs := append(args, "--auth-mode=disabled")
	overrideCfg, err := Load(overrideArgs)
	if err != nil {
		t.Fatalf("Load() with CLI override error = %v", err)
	}
	if overrideCfg.Auth.Mode != AuthModeDisabled {
		t.Fatalf("override Auth.Mode = %q, want %q", overrideCfg.Auth.Mode, AuthModeDisabled)
	}
}

func TestLoadAuthRejectsInvalidConfigurations(t *testing.T) {
	tests := []struct {
		name     string
		args     []string
		wantFlag string
	}{
		{
			name:     "unknown auth mode",
			args:     []string{"--auth-mode", "oidc"},
			wantFlag: "auth-mode",
		},
		{
			name:     "passkey missing rp id",
			args:     []string{"--auth-mode", "passkey", "--auth-origins", "https://sincro.home.arpa"},
			wantFlag: "auth-rp-id",
		},
		{
			name:     "passkey ipv4 rp id",
			args:     []string{"--auth-mode", "passkey", "--auth-rp-id", "127.0.0.1", "--auth-origins", "http://127.0.0.1:8086"},
			wantFlag: "auth-rp-id",
		},
		{
			name:     "passkey ipv6 rp id",
			args:     []string{"--auth-mode", "passkey", "--auth-rp-id", "::1", "--auth-origins", "https://sincro.home.arpa"},
			wantFlag: "auth-rp-id",
		},
		{
			name:     "passkey missing origins",
			args:     []string{"--auth-mode", "passkey", "--auth-rp-id", "sincro.home.arpa"},
			wantFlag: "auth-origins",
		},
		{
			name:     "passkey non-localhost http origin",
			args:     []string{"--auth-mode", "passkey", "--auth-rp-id", "sincro.home.arpa", "--auth-origins", "http://sincro.home.arpa:8086"},
			wantFlag: "auth-origins",
		},
		{
			name:     "passkey ip literal origin",
			args:     []string{"--auth-mode", "passkey", "--auth-rp-id", "sincro.home.arpa", "--auth-origins", "https://192.168.1.10"},
			wantFlag: "auth-origins",
		},
		{
			name:     "passkey origin with path",
			args:     []string{"--auth-mode", "passkey", "--auth-rp-id", "sincro.home.arpa", "--auth-origins", "https://sincro.home.arpa/auth"},
			wantFlag: "auth-origins",
		},
		{
			name:     "passkey origin host mismatch",
			args:     []string{"--auth-mode", "passkey", "--auth-rp-id", "sincro.home.arpa", "--auth-origins", "https://other.home.arpa"},
			wantFlag: "auth-origins",
		},
		{
			name:     "passkey suffix spoof mismatch",
			args:     []string{"--auth-mode", "passkey", "--auth-rp-id", "sincro.home.arpa", "--auth-origins", "https://evil-sincro.home.arpa"},
			wantFlag: "auth-origins",
		},
		{
			name:     "passkey localhost subdomain rejected",
			args:     []string{"--auth-mode", "passkey", "--auth-rp-id", "localhost", "--auth-origins", "http://app.localhost:8086"},
			wantFlag: "auth-origins",
		},
		{
			name:     "passkey empty origin entry",
			args:     []string{"--auth-mode", "passkey", "--auth-rp-id", "sincro.home.arpa", "--auth-origins", "https://sincro.home.arpa,"},
			wantFlag: "auth-origins",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			args := append([]string{"--frontend-dir", t.TempDir()}, networkArgs(t)...)
			args = append(args, test.args...)
			_, err := Load(args)
			if err == nil {
				t.Fatal("Load() error = nil, want validation error")
			}
			var flagErr *FlagError
			if !errors.As(err, &flagErr) || flagErr.Name != test.wantFlag {
				t.Fatalf("Load() error = %v, want FlagError(%q)", err, test.wantFlag)
			}
		})
	}
}

func TestFirstValidAuthOriginEnforcesWebAuthnSafetyRules(t *testing.T) {
	tests := []struct {
		raw  string
		want string
	}{
		{raw: "http://192.168.1.10:8086,https://192.168.1.10,http://sincro.home.arpa", want: ""},
		{raw: "http://192.168.1.10:8086, https://Sincro.Home.Arpa:8443", want: "https://sincro.home.arpa:8443"},
		{raw: "http://localhost:8086", want: "http://localhost:8086"},
		{raw: "https://sincro.home.arpa/path", want: ""},
	}
	for _, tc := range tests {
		if got := FirstValidAuthOrigin(tc.raw); got != tc.want {
			t.Fatalf("FirstValidAuthOrigin(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}
