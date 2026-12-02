//go:build windows

package datalock

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// The Windows counterpart of TestAcquireWaitsForReleaseUpToTheBound (the Unix test file is not built here).
// The test binary runs again as a helper process that holds the lock for the given time, then lets it go.
const (
	winHelperEnv  = "RFE_DATALOCK_WIN_HELPER"
	winHelperDir  = "RFE_DATALOCK_WIN_DIR"
	winHelperHold = "RFE_DATALOCK_WIN_HOLD"
	winTimeout    = 10 * time.Second
)

func TestMain(m *testing.M) {
	if os.Getenv(winHelperEnv) == "1" {
		dir := os.Getenv(winHelperDir)
		hold, err := time.ParseDuration(os.Getenv(winHelperHold))
		if err != nil {
			fmt.Fprintln(os.Stderr, "bad hold:", err)
			os.Exit(3)
		}
		l, err := Acquire(dir, Options{Wait: winTimeout})
		if err != nil {
			fmt.Fprintln(os.Stderr, "helper acquire:", err)
			os.Exit(4)
		}
		fmt.Fprintln(os.Stdout, "locked")
		time.Sleep(hold)
		if err := l.Close(); err != nil {
			fmt.Fprintln(os.Stderr, "helper close:", err)
			os.Exit(5)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

// startWinHelper starts a helper that holds the lock in dir for hold, and waits until it reports "locked".
func startWinHelper(t *testing.T, dir, hold string) *exec.Cmd {
	t.Helper()
	cmd := exec.Command(os.Args[0])
	cmd.Env = append(os.Environ(), winHelperEnv+"=1", winHelperDir+"="+dir, winHelperHold+"="+hold)
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	ready := make(chan error, 1)
	go func() {
		sc := bufio.NewScanner(out)
		for sc.Scan() {
			if strings.TrimSpace(sc.Text()) == "locked" {
				ready <- nil
				return
			}
		}
		ready <- errors.New("helper exited before it locked")
	}()
	select {
	case err := <-ready:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(winTimeout):
		t.Fatal("helper did not lock in time")
	}
	return cmd
}

func TestWindowsLockDelayedRelease(t *testing.T) {
	// A holder that lets go after 400 ms: Acquire waits for it and takes the lock well under a second later.
	dir := t.TempDir()
	helper := startWinHelper(t, dir, "400ms")
	start := time.Now()
	l, err := Acquire(dir, Options{Wait: winTimeout})
	if err != nil {
		t.Fatalf("Acquire should have waited for the 400ms holder: %v", err)
	}
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > 3*time.Second {
		t.Fatalf("hand-over took %v; polling must be well under a second", d)
	}
	_ = helper.Wait()

	// A holder that keeps the lock: a 150 ms bound makes Acquire give up with ErrLocked after about 150 ms.
	dir2 := t.TempDir()
	startWinHelper(t, dir2, "30s")
	start = time.Now()
	l2, err := Acquire(dir2, Options{Wait: 150 * time.Millisecond})
	if !errors.Is(err, ErrLocked) {
		if l2 != nil {
			_ = l2.Close()
		}
		t.Fatalf("err = %v, want ErrLocked after the bound", err)
	}
	if d := time.Since(start); d < 150*time.Millisecond || d > 3*time.Second {
		t.Fatalf("waited %v for a 150ms bound", d)
	}
}
