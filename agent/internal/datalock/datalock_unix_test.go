//go:build linux || darwin || freebsd || netbsd || openbsd || dragonfly

package datalock

import (
	"bufio"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

const (
	helperEnv  = "RFE_DATALOCK_TEST_HELPER"
	helperDir  = "RFE_DATALOCK_TEST_DIR"
	helperHold = "RFE_DATALOCK_TEST_HOLD"
	// helperTimeout bounds every wait on a helper process so a broken test fails instead of hanging.
	helperTimeout = 10 * time.Second
)

// TestMain lets the tests run this binary again as a helper process that holds a lock (see helperMain).
func TestMain(m *testing.M) {
	if mode := os.Getenv(helperEnv); mode != "" {
		helperMain(mode)
		return
	}
	os.Exit(m.Run())
}

// helperMain runs in the child process. "hold" takes the lock, prints "locked" and waits to be killed (or for
// RFE_DATALOCK_TEST_HOLD to pass); "hold-spawn" does the same after starting a "sleep" child of its own and
// printing "child <pid>"; "sleep" only waits.
func helperMain(mode string) {
	dir := os.Getenv(helperDir)
	switch mode {
	case "sleep":
		time.Sleep(helperTimeout * 6)
	case "hold", "hold-spawn":
		l, err := TryAcquire(dir, Options{})
		if err != nil {
			os.Stdout.WriteString("error " + err.Error() + "\n")
			os.Exit(3)
		}
		defer l.Close()
		if mode == "hold-spawn" {
			self, _ := os.Executable()
			cmd := exec.Command(self)
			cmd.Env = append(os.Environ(), helperEnv+"=sleep")
			if err := cmd.Start(); err != nil {
				os.Stdout.WriteString("error " + err.Error() + "\n")
				os.Exit(4)
			}
			os.Stdout.WriteString("child " + strconv.Itoa(cmd.Process.Pid) + "\n")
		}
		os.Stdout.WriteString("locked\n")
		hold := helperTimeout * 6
		if d, err := time.ParseDuration(os.Getenv(helperHold)); err == nil {
			hold = d
		}
		time.Sleep(hold)
	}
}

// startHelper starts a helper process in mode on dir, returns it with its stdout lines, and kills it at test end.
func startHelper(t *testing.T, mode, dir string, extraEnv ...string) (*exec.Cmd, *bufio.Scanner) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(self)
	cmd.Env = append(append(os.Environ(), helperEnv+"="+mode, helperDir+"="+dir), extraEnv...)
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cmd.Process.Kill()
		cmd.Wait()
	})
	return cmd, bufio.NewScanner(out)
}

// waitLine reads lines until one starts with prefix, failing the test on "error" lines, EOF or a timeout.
func waitLine(t *testing.T, sc *bufio.Scanner, prefix string) string {
	t.Helper()
	found := make(chan string, 1)
	go func() {
		for sc.Scan() {
			if strings.HasPrefix(sc.Text(), prefix) {
				found <- sc.Text()
				return
			}
			if strings.HasPrefix(sc.Text(), "error") {
				found <- sc.Text()
				return
			}
		}
		found <- "eof"
	}()
	select {
	case line := <-found:
		if !strings.HasPrefix(line, prefix) {
			t.Fatalf("helper said %q, want a line starting %q", line, prefix)
		}
		return line
	case <-time.After(helperTimeout):
		t.Fatalf("helper did not print %q within %v", prefix, helperTimeout)
		return ""
	}
}

func TestAcquireCreatesPrivateFileAndNeverUnlinksIt(t *testing.T) {
	dir := t.TempDir()
	l, err := Acquire(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, FileName)
	if l.Path() != path {
		t.Fatalf("Path = %q, want %q", l.Path(), path)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("lock file mode %v, want 0600", info.Mode().Perm())
	}
	data, _ := os.ReadFile(path)
	if strings.TrimSpace(string(data)) != strconv.Itoa(os.Getpid()) {
		t.Fatalf("lock file holds %q, want this pid %d (diagnostic only)", data, os.Getpid())
	}
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	if err := l.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("the lock file must stay after Close: %v", err)
	}
	l2, err := TryAcquire(dir, Options{})
	if err != nil {
		t.Fatalf("lock after Close: %v", err)
	}
	l2.Close()
}

func TestSecondAcquireInSameProcessRefusedAtOnce(t *testing.T) {
	dir := t.TempDir()
	l, err := Acquire(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	for name, try := range map[string]func() (*Lock, error){
		"TryAcquire":     func() (*Lock, error) { return TryAcquire(dir, Options{}) },
		"Acquire":        func() (*Lock, error) { return Acquire(dir, Options{Wait: helperTimeout}) },
		"other spelling": func() (*Lock, error) { return TryAcquire(filepath.Join(dir, "."), Options{}) },
	} {
		start := time.Now()
		if l2, err := try(); !errors.Is(err, ErrLocked) {
			if l2 != nil {
				l2.Close()
			}
			t.Fatalf("%s: err = %v, want ErrLocked", name, err)
		}
		if time.Since(start) > time.Second {
			t.Fatalf("%s waited %v for a lock this process holds", name, time.Since(start))
		}
	}
}

func TestLockReleasedAfterSIGKILL(t *testing.T) {
	dir := t.TempDir()
	cmd, out := startHelper(t, "hold", dir)
	waitLine(t, out, "locked")
	if l, err := TryAcquire(dir, Options{}); !errors.Is(err, ErrLocked) {
		if l != nil {
			l.Close()
		}
		t.Fatalf("while the helper holds it: err = %v, want ErrLocked", err)
	} else if want := strconv.Itoa(cmd.Process.Pid); !strings.Contains(err.Error(), want) {
		t.Fatalf("the error should name the holder pid %s as a hint: %v", want, err)
	}
	if err := cmd.Process.Signal(syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	cmd.Wait()
	l, err := Acquire(dir, Options{Wait: helperTimeout})
	if err != nil {
		t.Fatalf("lock after the holder was SIGKILLed: %v", err)
	}
	l.Close()
}

func TestLockNotInheritedBySidecar(t *testing.T) {
	dir := t.TempDir()
	cmd, out := startHelper(t, "hold-spawn", dir)
	childLine := waitLine(t, out, "child ")
	waitLine(t, out, "locked")
	childPID, err := strconv.Atoi(strings.TrimPrefix(childLine, "child "))
	if err != nil {
		t.Fatal(err)
	}
	// The child is not in the helper's process group cleanup: it is stopped here by its recorded pid.
	t.Cleanup(func() { syscall.Kill(childPID, syscall.SIGKILL) })
	if err := cmd.Process.Signal(syscall.SIGKILL); err != nil {
		t.Fatal(err)
	}
	cmd.Wait()
	if err := syscall.Kill(childPID, 0); err != nil {
		t.Fatalf("the child must outlive the lock holder for this test to mean anything: %v", err)
	}
	l, err := Acquire(dir, Options{Wait: helperTimeout})
	if err != nil {
		t.Fatalf("a child that outlived the holder kept the lock: %v", err)
	}
	l.Close()
}

func TestAcquireWaitsForReleaseUpToTheBound(t *testing.T) {
	dir := t.TempDir()
	_, out := startHelper(t, "hold", dir, helperHold+"=400ms")
	waitLine(t, out, "locked")
	start := time.Now()
	l, err := Acquire(dir, Options{Wait: helperTimeout})
	if err != nil {
		t.Fatalf("Acquire should have waited for the 400ms holder: %v", err)
	}
	l.Close()
	if d := time.Since(start); d > 2*time.Second {
		t.Fatalf("hand-over took %v; polling must be well under a second", d)
	}

	cmd2dir := t.TempDir()
	_, out2 := startHelper(t, "hold", cmd2dir)
	waitLine(t, out2, "locked")
	start = time.Now()
	if l, err := Acquire(cmd2dir, Options{Wait: 150 * time.Millisecond}); !errors.Is(err, ErrLocked) {
		if l != nil {
			l.Close()
		}
		t.Fatalf("err = %v, want ErrLocked after the bound", err)
	}
	if d := time.Since(start); d < 150*time.Millisecond || d > 3*time.Second {
		t.Fatalf("waited %v for a 150ms bound", d)
	}
}

func TestSymlinkInPlaceOfLockFileRefused(t *testing.T) {
	dir := t.TempDir()
	victim := filepath.Join(t.TempDir(), "victim")
	if err := os.WriteFile(victim, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(victim, filepath.Join(dir, FileName)); err != nil {
		t.Fatal(err)
	}
	l, err := TryAcquire(dir, Options{})
	if err == nil {
		l.Close()
		t.Fatal("a symlink in place of the lock file was followed")
	}
	if data, _ := os.ReadFile(victim); string(data) != "keep" {
		t.Fatalf("the symlink target was written to: %q", data)
	}
	if _, err := Held(dir); err == nil {
		t.Fatal("Held followed the symlink too")
	}
}

func TestMissingDirNeedsCreateDir(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "new", "data")
	if l, err := TryAcquire(dir, Options{}); err == nil {
		l.Close()
		t.Fatal("a missing data dir was accepted without CreateDir")
	}
	if _, err := os.Stat(dir); err == nil {
		t.Fatal("the data dir was created without CreateDir")
	}
	l, err := TryAcquire(dir, Options{CreateDir: true})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if info, err := os.Stat(dir); err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("created dir: %v, %v; want mode 0700", info, err)
	}
}

func TestHeld(t *testing.T) {
	dir := t.TempDir()
	if h, err := Held(dir); err != nil || h {
		t.Fatalf("no lock file: held=%v err=%v", h, err)
	}
	if _, err := os.Stat(filepath.Join(dir, FileName)); err == nil {
		t.Fatal("Held created the lock file")
	}
	if h, err := Held(filepath.Join(dir, "missing")); err != nil || h {
		t.Fatalf("missing dir: held=%v err=%v", h, err)
	}
	_, out := startHelper(t, "hold", dir)
	waitLine(t, out, "locked")
	if h, err := Held(dir); err != nil || !h {
		t.Fatalf("held by a helper: held=%v err=%v", h, err)
	}
	own := t.TempDir()
	l, err := TryAcquire(own, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if h, err := Held(own); err != nil || !h {
		t.Fatalf("held by this process: held=%v err=%v", h, err)
	}
	l.Close()
	if h, err := Held(own); err != nil || h {
		t.Fatalf("after Close: held=%v err=%v", h, err)
	}
}
