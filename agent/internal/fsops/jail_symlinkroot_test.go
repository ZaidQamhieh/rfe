package fsops

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// A device jail given as the resolved path under a symlinked global root is inside the allowed tree.
func TestJailedAcceptsResolvedFormOfSymlinkedRoot(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink fixture")
	}
	base := t.TempDir()
	real := filepath.Join(base, "real")
	guest := filepath.Join(real, "guest")
	if err := os.MkdirAll(guest, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(guest, "f.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(base, "shared")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	jailed := New([]string{link}, false).Jailed(guest)
	if _, err := jailed.Resolve(filepath.Join(guest, "f.txt")); err != nil {
		t.Fatalf("path inside the jail refused: %v", err)
	}
}

// A root that cannot be resolved (missing) is skipped, and a jail outside every root stays deny-all.
func TestJailedUnresolvableRootDenies(t *testing.T) {
	base := t.TempDir()
	outside := filepath.Join(base, "elsewhere")
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	jailed := New([]string{filepath.Join(base, "gone")}, false).Jailed(outside)
	if _, err := jailed.Resolve(outside); err == nil {
		t.Fatal("jail outside every root was accepted")
	}
}
