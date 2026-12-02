package daemon

import (
	"errors"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
)

// TestNewRefusesWhileDataDirLockedAndReleasesOnClose: a daemon does not start on a data dir another holder has
// locked (and then opens nothing in it), takes the lock for its life, and lets go on Close.
func TestNewRefusesWhileDataDirLockedAndReleasesOnClose(t *testing.T) {
	dir := t.TempDir()
	l, err := datalock.TryAcquire(dir, datalock.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := New(Options{Addr: "127.0.0.1:0", DataDir: dir, Logf: t.Logf}); !errors.Is(err, datalock.ErrLocked) {
		t.Fatalf("New while locked: err = %v, want datalock.ErrLocked", err)
	}
	l.Close()
	d, err := New(Options{Addr: "127.0.0.1:0", DataDir: dir, Logf: t.Logf})
	if err != nil {
		t.Fatal(err)
	}
	if held, err := datalock.Held(dir); err != nil || !held {
		t.Fatalf("a running daemon must hold the lock: held=%v err=%v", held, err)
	}
	d.Close()
	l2, err := datalock.TryAcquire(dir, datalock.Options{})
	if err != nil {
		t.Fatalf("Close did not release the lock: %v", err)
	}
	l2.Close()
}
