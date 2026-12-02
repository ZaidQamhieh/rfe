package daemon

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
)

// TestRunPairWhileAnAgentHoldsTheDataDirCreatesNothing: with the lock held (an agent is running) and no identity or
// database yet, pairing must fail without making a certificate, a key or a database.
func TestRunPairWhileAnAgentHoldsTheDataDirCreatesNothing(t *testing.T) {
	dir := t.TempDir()
	l, err := datalock.TryAcquire(dir, datalock.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	var out bytes.Buffer
	if err := RunPair(dir, PairOptions{JSON: true}, &out); err == nil {
		t.Fatalf("RunPair succeeded on a locked data dir with no identity: %s", out.String())
	}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if e.Name() != datalock.FileName {
			t.Errorf("RunPair created %s in a data dir an agent holds", e.Name())
		}
	}
}

// TestRunPairWorksWhileAnAgentHoldsTheDataDir: pairing keeps working against a running agent's identity and database,
// and without a running agent it takes the lock only for its own duration.
func TestRunPairWorksWhileAnAgentHoldsTheDataDir(t *testing.T) {
	dir := t.TempDir()
	var out bytes.Buffer
	if err := RunPair(dir, PairOptions{JSON: true}, &out); err != nil { // no agent: creates the identity and database
		t.Fatal(err)
	}
	l, err := datalock.TryAcquire(dir, datalock.Options{}) // the lock RunPair took is gone
	if err != nil {
		t.Fatalf("RunPair kept the data dir lock: %v", err)
	}
	defer l.Close()
	certBefore, err := os.ReadFile(filepath.Join(dir, "agent-cert.pem"))
	if err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := RunPair(dir, PairOptions{JSON: true}, &out); err != nil { // an agent holds the lock now
		t.Fatal(err)
	}
	var got pairJSON
	if err := json.Unmarshal(out.Bytes(), &got); err != nil || got.PairingCode == "" {
		t.Fatalf("live pairing printed %q (%v)", out.String(), err)
	}
	if certAfter, _ := os.ReadFile(filepath.Join(dir, "agent-cert.pem")); !bytes.Equal(certAfter, certBefore) {
		t.Fatal("the certificate changed")
	}
}
