package upgrade

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/store"
)

// rivalCreatesDataDir swaps renameDir for one that refuses to rename onto an existing path (as Windows does) and
// that, right after the old data dir has been moved aside, creates the data dir again like an agent starting in that
// gap; fill runs on the new directory.
func rivalCreatesDataDir(t *testing.T, data string, fill func(dir string)) {
	t.Helper()
	orig := renameDir
	var once sync.Once
	renameDir = func(from, to string) error {
		if _, err := os.Lstat(to); err == nil {
			return &os.LinkError{Op: "rename", Old: from, New: to, Err: os.ErrExist}
		}
		err := orig(from, to)
		if err == nil && from == data {
			once.Do(func() {
				if err := os.Mkdir(data, 0o700); err != nil {
					t.Error(err)
					return
				}
				if fill != nil {
					fill(data)
				}
			})
		}
		return err
	}
	t.Cleanup(func() { renameDir = orig })
}

func TestRestoreRollsBackWhenAnEmptyDataDirAppearedDuringTheSwap(t *testing.T) {
	dir := newData(t)
	before := read(t, filepath.Join(dir, store.DBFile))
	snapshot(t, dir, t0)
	rivalCreatesDataDir(t, dir, nil)
	_, err := RestoreSnapshot(RestoreOptions{DataDir: dir, Now: func() time.Time { return t0.Add(time.Hour) }})
	if err == nil {
		t.Fatal("the swap succeeded although the data dir had been recreated")
	}
	if !bytes.Equal(read(t, filepath.Join(dir, store.DBFile)), before) {
		t.Fatalf("the old data dir was not put back after %v", err)
	}
	if left, _ := filepath.Glob(dir + ".*"); len(left) != 0 {
		t.Fatalf("a failed swap left %v beside the data dir", left)
	}
}

func TestRestoreNeverDeletesWhatAppearedInTheDataDirDuringTheSwap(t *testing.T) {
	dir := newData(t)
	snapshot(t, dir, t0)
	rivalCreatesDataDir(t, dir, func(d string) {
		if err := os.WriteFile(filepath.Join(d, "agent.db"), []byte("new agent's work"), 0o600); err != nil {
			t.Error(err)
		}
	})
	_, err := RestoreSnapshot(RestoreOptions{DataDir: dir, Now: func() time.Time { return t0.Add(time.Hour) }})
	if err == nil {
		t.Fatal("the swap succeeded although the data dir had been recreated")
	}
	if got := read(t, filepath.Join(dir, "agent.db")); string(got) != "new agent's work" {
		t.Fatalf("the other process's file was changed: %q", got)
	}
	// Fail closed: the message says where the old data and the restored copy are, and both still exist.
	stamp := "20260301T110000Z"
	for _, p := range []string{dir + ".before-restore-" + stamp, dir + ".restored-" + stamp} {
		if _, serr := os.Stat(p); serr != nil || !strings.Contains(err.Error(), p) {
			t.Fatalf("%s must exist and be named in the error (stat %v): %v", p, serr, err)
		}
	}
}
