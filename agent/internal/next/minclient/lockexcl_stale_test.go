package minclient

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestStaleLockThatCannotBeRemovedGivesUpAtTheWaitLimit(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can remove files from a read-only directory")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "min.lock")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * lockStaleAfter)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(dir, 0o700) })
	saved := lockWait
	lockWait = 100 * time.Millisecond
	t.Cleanup(func() { lockWait = saved })

	start := time.Now()
	_, err := lockExcl(path)
	if !errors.Is(err, ErrLockBusy) {
		t.Fatalf("err = %v, want ErrLockBusy", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("gave up after %v", elapsed)
	}
}
