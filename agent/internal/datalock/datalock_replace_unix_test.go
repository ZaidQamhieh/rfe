//go:build linux || darwin || freebsd || netbsd || openbsd || dragonfly

package datalock

import (
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"testing"
	"time"
)

// flockHeld reports whether another open file description cannot take an exclusive flock on path right now.
func flockHeld(t *testing.T, path string) bool {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if err == nil {
		syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		return false
	}
	if err != syscall.EWOULDBLOCK {
		t.Fatalf("flock: %v", err)
	}
	return true
}

func TestDroppedLockStaysHeldUntilClose(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, FileName)
	func() {
		if _, err := Acquire(dir, Options{}); err != nil { // the *Lock is dropped on purpose
			t.Fatal(err)
		}
	}()
	t.Cleanup(func() {
		heldMu.Lock()
		delete(held, path) // the dropped Lock cannot be closed any more; the file closes when it is collected
		heldMu.Unlock()
	})
	for range 10 {
		runtime.GC()
		time.Sleep(20 * time.Millisecond)
		if !flockHeld(t, path) {
			t.Fatal("the lock was released although Close was never called (the file was garbage collected)")
		}
	}
}

func TestHardLinkedLockFileRefusedAndNotTruncated(t *testing.T) {
	dir := t.TempDir()
	victim := filepath.Join(t.TempDir(), "victim")
	if err := os.WriteFile(victim, []byte("keep this content"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(victim, filepath.Join(dir, FileName)); err != nil {
		t.Skipf("hard links not supported here: %v", err)
	}
	l, err := TryAcquire(dir, Options{})
	if err == nil {
		l.Close()
		t.Fatal("a hard-linked lock file was accepted")
	}
	if data, _ := os.ReadFile(victim); string(data) != "keep this content" {
		t.Fatalf("the other name of the file was written to: %q", data)
	}
}

func TestAcquireNoticesTheDirectoryWasSwappedWhileWaiting(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	cmd, out := startHelper(t, "hold", dir)
	waitLine(t, out, "locked")
	type result struct {
		l   *Lock
		err error
	}
	done := make(chan result, 1)
	go func() {
		l, err := Acquire(dir, Options{Wait: helperTimeout})
		done <- result{l, err}
	}()
	// Give the waiter time to open the old lock file (if it is late it opens the new one, which also passes).
	time.Sleep(300 * time.Millisecond)
	if err := os.Rename(dir, dir+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Process.Signal(syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	cmd.Wait()
	var r result
	select {
	case r = <-done:
	case <-time.After(helperTimeout):
		t.Fatal("Acquire did not return after the holder died")
	}
	if r.err != nil {
		t.Fatal(r.err)
	}
	defer r.l.Close()
	if !flockHeld(t, filepath.Join(dir, FileName)) {
		t.Fatal("Acquire returned a lock on the swapped-out directory's file; the new directory is not locked")
	}
}
