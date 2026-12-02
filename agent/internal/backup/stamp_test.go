package backup

import (
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/revlog"
)

// TestCreateWaitsForOpenRevocation checks that an archive is not taken while a revocation transaction is open.
func TestCreateWaitsForOpenRevocation(t *testing.T) {
	dir, _ := newDataDir(t)
	tx, err := revlog.Begin(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Append(revlog.KindRevoke, "device-1"); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	dest := t.TempDir()
	done := make(chan error, 1)
	go func() {
		_, _, err := Create(dir, dest, Options{Label: LabelManual, AgentVersion: "test"})
		done <- err
	}()
	select {
	case err := <-done:
		tx.Rollback()
		t.Fatalf("Create finished while a revocation transaction was open (err %v); its snapshot can miss that commit", err)
	case <-time.After(200 * time.Millisecond):
	}
	tx.Committed()
	tx.Rollback()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Create did not finish after the revocation transaction ended")
	}
}
