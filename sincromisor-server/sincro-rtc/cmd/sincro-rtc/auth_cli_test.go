package main

import (
	"path/filepath"
	"testing"
)

func TestRunDispatchesAuthSubcommandWithoutServerFlags(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "auth", "auth.db")
	if err := run([]string{"auth", "create-bootstrap", "--db-path", dbPath}); err != nil {
		t.Fatalf("run(auth create-bootstrap) error = %v", err)
	}
}
