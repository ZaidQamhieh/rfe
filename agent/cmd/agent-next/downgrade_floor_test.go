package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/minclient"
	"github.com/ZaidQamhieh/rfe/agent/internal/upgrade"
)

// FR-12 / SR-15: Downgrade swaps the data dir and can then fail (moving the version pointer); the floor must be
// carried into the restored dir on that path too.
func TestDowngradeCarriesFloorEvenWhenDowngradeFailsAfterTheSwap(t *testing.T) {
	oldDir, dataDir := t.TempDir(), t.TempDir()
	if _, err := minclient.Raise(oldDir, 6); err != nil {
		t.Fatal(err)
	}
	derr := errors.New("move the version pointer: disk full")
	res := &upgrade.DowngradeResult{Restored: true, OldDir: oldDir}
	if err := carryFloorAfterDowngrade(res, derr, dataDir); !errors.Is(err, derr) {
		t.Fatalf("the downgrade error must still be returned: %v", err)
	}
	if n, err := minclient.Read(dataDir); err != nil || n != 6 {
		t.Fatalf("floor in the restored dir = %d, %v; want 6", n, err)
	}
}

func TestDowngradeCarryFailureSaysNotToStart(t *testing.T) {
	oldDir, dataDir := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(oldDir, minclient.File), []byte("garbage"), 0o600); err != nil {
		t.Fatal(err)
	}
	derr := errors.New("move the version pointer: disk full")
	for _, d := range []error{nil, derr} {
		err := carryFloorAfterDowngrade(&upgrade.DowngradeResult{Restored: true, OldDir: oldDir}, d, dataDir)
		if err == nil || !strings.Contains(err.Error(), "do not start") {
			t.Fatalf("carry failure with downgrade error %v: %v", d, err)
		}
		if d != nil && !errors.Is(err, d) {
			t.Fatalf("the downgrade error is lost: %v", err)
		}
	}
}

func TestDowngradeWithoutARestoreCarriesNothing(t *testing.T) {
	derr := errors.New("target bundle does not verify")
	if err := carryFloorAfterDowngrade(nil, derr, t.TempDir()); !errors.Is(err, derr) {
		t.Fatalf("nil result: %v", err)
	}
	if err := carryFloorAfterDowngrade(&upgrade.DowngradeResult{}, nil, t.TempDir()); err != nil {
		t.Fatalf("pointer-only downgrade: %v", err)
	}
}
