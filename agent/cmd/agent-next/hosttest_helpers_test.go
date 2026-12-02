package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	store "github.com/ZaidQamhieh/rfe/agent/internal/next/store"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

func captureStdout(t *testing.T, fn func() error) (string, error) {
	t.Helper()
	out, err := os.CreateTemp(t.TempDir(), "stdout-*")
	if err != nil {
		t.Fatal(err)
	}
	old := os.Stdout
	os.Stdout = out
	callErr := fn()
	os.Stdout = old
	if _, err := out.Seek(0, io.SeekStart); err != nil {
		t.Fatal(err)
	}
	data, readErr := io.ReadAll(out)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
	return string(data), callErr
}

func discardStderr(t *testing.T, fn func() error) error {
	t.Helper()
	out, err := os.CreateTemp(t.TempDir(), "stderr-*")
	if err != nil {
		t.Fatal(err)
	}
	old := os.Stderr
	os.Stderr = out
	callErr := fn()
	os.Stderr = old
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
	return callErr
}

// createDevice stores a paired device the way a code pairing does (the id doubles as the client id).
func createDevice(db *store.DB, id, label, token string) error {
	now := time.Now().Unix()
	hash := "code-" + id
	if err := db.AddPairingCode(store.PairingCode{Hash: hash, Expires: now + 600}, now); err != nil {
		return err
	}
	_, _, err := db.PairWithCode(hash, store.DeviceSpec{ID: id, ClientID: "client-" + id, Label: label,
		TokenHash: store.HashToken(token), PublicKey: "key-" + id, Origin: store.OriginCode, Now: now})
	return err
}

// appendAudit stores one audit entry.
func appendAudit(db *store.DB, action, actor, target, detail string) error {
	_, err := db.AppendAudit(store.AuditEntry{At: time.Now().Unix(), Action: action, Actor: actor, Target: target, Detail: detail}, 0)
	return err
}

// runAdmin runs a subcommand by name against the process's stdout and stderr.
func runHost(name string, args []string) error {
	for _, c := range commands {
		if c.name == name {
			return c.run(args, os.Stdout, os.Stderr)
		}
	}
	return fmt.Errorf("unknown command %q", name)
}

// initializeAdminData makes a data dir holding the identity and an empty agent-next database.
func initializeAdminData(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if _, err := security.LoadOrCreateCert(dir); err != nil {
		t.Fatalf("initialize identity: %v", err)
	}
	db, err := store.Open(filepath.Join(dir, store.DBFile))
	if err != nil {
		t.Fatalf("initialize database: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	return dir
}
