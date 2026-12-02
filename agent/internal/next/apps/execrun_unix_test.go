//go:build unix

package apps

import (
	"context"
	"testing"
	"time"
)

// A launcher that spawns the app and exits must not make execRun wait for the app: the app inherits
// the discarded output, and waiting for it to close kept the single launch slot busy until the timeout.
func TestExecRunReturnsWhenTheProgramExitsEvenIfItLeftAChildRunning(t *testing.T) {
	start := time.Now()
	if err := execRun(context.Background(), "sh", "-c", "sleep 3 &"); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > time.Second {
		t.Fatalf("execRun took %v; it waited for the child", d)
	}
}
