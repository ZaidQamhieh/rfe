package main

import (
	"path/filepath"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

func TestAddUserCreatesAccountOnce(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("RFE_PASSWORD", "correct-horse-battery")
	if err := cmdAddUser([]string{"-data", dir, "owner"}); err != nil {
		t.Fatal(err)
	}
	if err := cmdAddUser([]string{"-data", dir, "owner"}); err == nil {
		t.Fatal("a second account with the same name was accepted")
	}
	db, err := store.Open(filepath.Join(dir, store.DBFile))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	u, err := db.UserByUsername("owner")
	if err != nil || u == nil {
		t.Fatalf("account not stored: %v", err)
	}
	t.Setenv("RFE_PASSWORD", "short")
	if err := cmdAddUser([]string{"-data", dir, "other"}); err == nil {
		t.Fatal("a short password was accepted")
	}
}
