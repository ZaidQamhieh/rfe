package main

import (
	"path/filepath"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/minclient"
)

// FR-12 / SR-15: a restore into a new directory, made while no daemon runs, carries the live floor, so an older
// backup (which holds no floor) cannot lower it.
func TestRestoreCarriesMinClientFloor(t *testing.T) {
	dir := initializeAdminData(t)
	if out, err := captureStdout(t, func() error { return runHost("backup", []string{"-data", dir}) }); err != nil {
		t.Fatalf("backup: %v\n%s", err, out)
	}
	if _, err := minclient.Raise(dir, 7); err != nil { // raised after the backup was taken
		t.Fatal(err)
	}
	target := filepath.Join(t.TempDir(), "restored")
	if out, err := captureStdout(t, func() error { return runHost("restore", []string{onlyArchive(t, dir), target, "-data", dir}) }); err != nil {
		t.Fatalf("restore: %v\n%s", err, out)
	}
	if n, err := minclient.Read(target); err != nil || n != 7 {
		t.Fatalf("restored dir floor = %d, %v; want 7", n, err)
	}
	if n, _ := minclient.Read(dir); n != 7 {
		t.Fatalf("live dir floor = %d after restore; want it untouched at 7", n)
	}
}

// A restore with no live floor file anywhere still persists the compiled-in floor in the new dir.
func TestRestoreWithoutLiveFloorWritesTheCompiledOne(t *testing.T) {
	dir := initializeAdminData(t)
	if out, err := captureStdout(t, func() error { return runHost("backup", []string{"-data", dir}) }); err != nil {
		t.Fatalf("backup: %v\n%s", err, out)
	}
	target := filepath.Join(t.TempDir(), "restored")
	if out, err := captureStdout(t, func() error { return runHost("restore", []string{onlyArchive(t, dir), target, "-data", dir}) }); err != nil {
		t.Fatalf("restore: %v\n%s", err, out)
	}
	if n, err := minclient.Read(target); err != nil || n != minclient.Compiled {
		t.Fatalf("restored dir floor = %d, %v; want %d", n, err, minclient.Compiled)
	}
}

// rollback-data replaces the data dir with the premigration snapshot; the floor of the dir it replaces survives.
func TestRollbackDataKeepsMinClientFloor(t *testing.T) {
	dir := initializeAdminData(t)
	if out, err := captureStdout(t, func() error { return runHost("backup", []string{"-data", dir, "-label", "premigration"}) }); err != nil {
		t.Fatalf("backup: %v\n%s", err, out)
	}
	if _, err := minclient.Raise(dir, 9); err != nil {
		t.Fatal(err)
	}
	if out, err := captureStdout(t, func() error { return runHost("rollback-data", []string{"-data", dir}) }); err != nil {
		t.Fatalf("rollback-data: %v\n%s", err, out)
	}
	if n, err := minclient.Read(dir); err != nil || n != 9 {
		t.Fatalf("data dir floor after rollback = %d, %v; want 9", n, err)
	}
}
