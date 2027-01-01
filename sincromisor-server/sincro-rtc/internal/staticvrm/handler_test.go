package staticvrm

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestNewDefaultVRMHandler(t *testing.T) {
	fallbackDir := t.TempDir()
	charactersDir := filepath.Join(fallbackDir, "characters")
	if err := os.MkdirAll(charactersDir, 0o755); err != nil {
		t.Fatalf("mkdir fallback characters: %v", err)
	}
	if err := os.WriteFile(filepath.Join(charactersDir, "default.vrm"), []byte("builtin-vrm"), 0o644); err != nil {
		t.Fatalf("write fallback vrm: %v", err)
	}
	fallback := http.FileServer(http.Dir(fallbackDir))

	t.Run("未配置時は同梱のdefault.vrmへフォールバックする", func(t *testing.T) {
		customDir := t.TempDir()
		handler := NewDefaultVRMHandler(customDir, fallback)
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/characters/default.vrm", nil)
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK || rec.Body.String() != "builtin-vrm" {
			t.Fatalf("status=%d body=%q, want 200 builtin-vrm", rec.Code, rec.Body.String())
		}
	})

	t.Run("カスタムdefault.vrm配置時は優先配信しno-cacheを付与する", func(t *testing.T) {
		customDir := t.TempDir()
		if err := os.WriteFile(filepath.Join(customDir, "default.vrm"), []byte("custom-vrm"), 0o644); err != nil {
			t.Fatalf("write custom vrm: %v", err)
		}
		handler := NewDefaultVRMHandler(customDir, fallback)
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/characters/default.vrm", nil)
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK || rec.Body.String() != "custom-vrm" {
			t.Fatalf("status=%d body=%q, want 200 custom-vrm", rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
			t.Fatalf("Cache-Control = %q, want no-cache", got)
		}
	})

	t.Run("HEAD要求でもカスタムdefault.vrmのメタ情報を返す", func(t *testing.T) {
		customDir := t.TempDir()
		if err := os.WriteFile(filepath.Join(customDir, "default.vrm"), []byte("custom-head"), 0o644); err != nil {
			t.Fatalf("write custom vrm: %v", err)
		}
		handler := NewDefaultVRMHandler(customDir, fallback)
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodHead, "/characters/default.vrm", nil)
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK || rec.Body.Len() != 0 {
			t.Fatalf("status=%d len=%d, want 200 empty body", rec.Code, rec.Body.Len())
		}
		if got := rec.Header().Get("Content-Length"); got != "11" {
			t.Fatalf("Content-Length = %q, want 11", got)
		}
	})

	t.Run("default.vrmがディレクトリや外部シンボリックリンクの場合はフォールバックする", func(t *testing.T) {
		dirCase := t.TempDir()
		if err := os.Mkdir(filepath.Join(dirCase, "default.vrm"), 0o755); err != nil {
			t.Fatalf("mkdir default.vrm: %v", err)
		}
		rec := httptest.NewRecorder()
		NewDefaultVRMHandler(dirCase, fallback).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/characters/default.vrm", nil))
		if rec.Code != http.StatusOK || rec.Body.String() != "builtin-vrm" {
			t.Fatalf("dir case: status=%d body=%q, want 200 builtin-vrm", rec.Code, rec.Body.String())
		}

		outsideDir := t.TempDir()
		secret := filepath.Join(outsideDir, "secret.vrm")
		if err := os.WriteFile(secret, []byte("outside-secret"), 0o644); err != nil {
			t.Fatalf("write outside file: %v", err)
		}
		symlinkCase := t.TempDir()
		if err := os.Symlink(secret, filepath.Join(symlinkCase, "default.vrm")); err != nil {
			t.Fatalf("symlink default.vrm: %v", err)
		}
		rec2 := httptest.NewRecorder()
		NewDefaultVRMHandler(symlinkCase, fallback).ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/characters/default.vrm", nil))
		if rec2.Code != http.StatusOK || rec2.Body.String() != "builtin-vrm" {
			t.Fatalf("symlink escape case: status=%d body=%q, want 200 builtin-vrm", rec2.Code, rec2.Body.String())
		}
	})
}
