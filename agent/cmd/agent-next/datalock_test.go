package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
	"github.com/ZaidQamhieh/rfe/agent/internal/launcher"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/legacyimport"
)

// holdDataDir takes the data-dir lock of a fresh directory (as a running agent would) until the test ends.
func holdDataDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	l, err := datalock.TryAcquire(dir, datalock.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	return dir
}

// wantLockedExit fails unless a command printed the "starting or busy" message and exited with ExitDataLocked.
func wantLockedExit(t *testing.T, name string, code int, errOut string) {
	t.Helper()
	if code != launcher.ExitDataLocked || !strings.Contains(errOut, msgDataLocked) {
		t.Errorf("%s: exit %d, stderr %q; want exit %d and %q", name, code, errOut, launcher.ExitDataLocked, msgDataLocked)
	}
}

// TestRollbackDataTakesLock: rollback-data replaces the data dir, so it must refuse while the dir is locked and
// leave no restored or set-aside directory behind.
func TestRollbackDataTakesLock(t *testing.T) {
	dir := holdDataDir(t)
	code, _, errOut := cli("rollback-data", "-data", dir)
	wantLockedExit(t, "rollback-data", code, errOut)
	siblings, _ := filepath.Glob(dir + ".*")
	if len(siblings) != 0 {
		t.Errorf("rollback-data left %v beside a locked data dir", siblings)
	}
}

// TestRestoreTargetLocked: restoring into a directory an agent holds is refused as locked, before the archive is read.
func TestRestoreTargetLocked(t *testing.T) {
	target := holdDataDir(t)
	code, _, errOut := cli("restore", filepath.Join(t.TempDir(), "no-such-archive.tar.gz"), target, "-data", t.TempDir())
	wantLockedExit(t, "restore", code, errOut)
}

// TestOfflineWritersRefuseALockedDataDir covers adduser, backup, selfcheck, import and the daemon itself: each
// exits ExitDataLocked and writes nothing into the directory.
func TestOfflineWritersRefuseALockedDataDir(t *testing.T) {
	t.Setenv("RFE_PASSWORD", "long-enough-password")
	oldDir, _ := oldAgentDir(t)
	oldLock, err := datalock.TryAcquire(oldDir.DataDir, datalock.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer oldLock.Close()
	locked := holdDataDir(t)
	for _, c := range []struct {
		name string
		dir  string
		args []string
	}{
		{"adduser", locked, []string{"adduser", "someone", "-data", locked}},
		{"backup", locked, []string{"backup", "-data", locked}},
		{"selfcheck", locked, []string{"selfcheck", "-data", locked}},
		{"import", oldDir.DataDir, []string{cmdImport, "-" + flagData, oldDir.DataDir}},
		{"serve", locked, []string{cmdServe, "-" + flagAddr, loopbackAny, "-" + flagData, locked}},
	} {
		before := dirState(t, c.dir)
		code, _, errOut := cli(c.args...)
		wantLockedExit(t, c.name, code, errOut)
		if after := dirState(t, c.dir); len(after) != len(before) {
			t.Errorf("%s changed the locked data dir: before %v after %v", c.name, before, after)
		}
	}
	if _, err := os.Stat(filepath.Join(oldDir.DataDir, legacyimport.NewDBName)); err == nil {
		t.Error("import wrote the new database into a locked data dir")
	}
}
