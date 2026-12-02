package upgrade

import (
	"errors"
	"path/filepath"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
)

// TestRestoreSnapshotRefusesALockedDataDir: the swap must not start while another process holds the data-dir lock,
// and nothing is created beside the directory.
func TestRestoreSnapshotRefusesALockedDataDir(t *testing.T) {
	dir := t.TempDir()
	l, err := datalock.TryAcquire(dir, datalock.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if _, err := RestoreSnapshot(RestoreOptions{DataDir: dir}); !errors.Is(err, datalock.ErrLocked) {
		t.Fatalf("err = %v, want datalock.ErrLocked", err)
	}
	if siblings, _ := filepath.Glob(dir + ".*"); len(siblings) != 0 {
		t.Fatalf("left %v beside a locked data dir", siblings)
	}
}
