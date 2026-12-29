package main

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/auth"
	"github.com/Sincromisor/Sincromisor/sincromisor-server/sincro-rtc/internal/config"
)

func TestRunDispatchesAuthSubcommandWithoutServerFlags(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "auth", "auth.db")
	if err := run([]string{"auth", "create-bootstrap", "--db-path", dbPath}); err != nil {
		t.Fatalf("run(auth create-bootstrap) error = %v", err)
	}
	if err := run([]string{"auth", "list-users", "--db-path", dbPath}); err != nil {
		t.Fatalf("run(auth list-users) error = %v", err)
	}
}

func TestStartupFailureLogAttrsExposeSafeDetailCodeWithoutLeakingSecrets(t *testing.T) {
	cfg := config.AuthConfig{
		Mode:       config.AuthModePasskey,
		RPID:       "sincro.home.arpa",
		RawOrigins: "https://secret-host.example/extra-path",
	}
	err := cfg.Validate()
	if err == nil {
		t.Fatal("cfg.Validate() = nil, want error")
	}

	var buf bytes.Buffer
	newJSONLogger(&buf).Error("sincro-rtc startup failed", startupFailureLogAttrs(err, false)...)
	if strings.Contains(buf.String(), "secret-host.example") {
		t.Fatalf("startup log leaked raw origin URL: %s", buf.String())
	}
	var event map[string]any
	if unmarshalErr := json.Unmarshal(buf.Bytes(), &event); unmarshalErr != nil {
		t.Fatalf("unmarshal log JSON: %v", unmarshalErr)
	}
	if event["flag"] != "auth-origins" || event["detail_code"] != "auth_origins_extra_components" {
		t.Fatalf("unexpected startup failure event: %#v", event)
	}

	buf.Reset()
	newJSONLogger(&buf).Error("sincro-rtc auth cli failed", startupFailureLogAttrs(auth.ErrBootstrapUnavailable, true)...)
	event = nil
	if unmarshalErr := json.Unmarshal(buf.Bytes(), &event); unmarshalErr != nil {
		t.Fatalf("unmarshal cli log JSON: %v", unmarshalErr)
	}
	if event["reason"] != "cli_failed" || event["detail_code"] != "bootstrap_unavailable" || event["hint"] == "" {
		t.Fatalf("unexpected cli failure event: %#v", event)
	}
}
