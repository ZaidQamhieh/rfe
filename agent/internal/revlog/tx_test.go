package revlog

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A transaction's lines are taken back when it is rolled back, and kept once it is committed.
func TestTxRollbackTakesBackItsLines(t *testing.T) {
	dir := t.TempDir()
	if err := Append(dir, "keep", KindRevoke, time.Now()); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, LogFile)
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}

	lg, err := Begin(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := lg.Append(KindRemove, "gone"); err != nil {
		t.Fatal(err)
	}
	lg.Rollback()
	if after, _ := os.ReadFile(path); string(after) != string(before) {
		t.Fatalf("rollback left %q, want %q", after, before)
	}

	lg, err = Begin(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := lg.Append(KindRemove, "kept"); err != nil {
		t.Fatal(err)
	}
	lg.Committed()
	lg.Rollback()
	got, err := Read(path)
	if err != nil || len(got) != 2 || got[1].DeviceID != "kept" || got[1].Kind != KindRemove {
		t.Fatalf("after commit log = %+v, %v", got, err)
	}
}

// An empty dir gives a transaction that writes nothing and never fails.
func TestTxWithoutDirWritesNothing(t *testing.T) {
	lg, err := Begin("")
	if err != nil {
		t.Fatal(err)
	}
	if err := lg.Append(KindRevoke, "x"); err != nil {
		t.Fatal(err)
	}
	lg.Rollback()
}
