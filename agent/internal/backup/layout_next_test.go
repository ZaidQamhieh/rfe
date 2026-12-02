package backup

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	nextstore "github.com/ZaidQamhieh/rfe/agent/internal/next/store"
	"github.com/ZaidQamhieh/rfe/agent/internal/revlog"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
	"github.com/ZaidQamhieh/rfe/agent/internal/store"
)

// useNextLayout switches the package to the agent-next layout for one test and restores the legacy one after.
func useNextLayout(t *testing.T) {
	t.Helper()
	UseLayout(Layout{DBFile: nextstore.DBFile, Open: func(dir string) (Replayer, error) {
		db, err := nextstore.Open(filepath.Join(dir, nextstore.DBFile))
		if err != nil {
			return nil, err
		}
		return db, nil
	}})
	t.Cleanup(func() {
		UseLayout(Layout{DBFile: store.DBFile, Open: func(dir string) (Replayer, error) {
			db, err := store.Open(dir)
			if err != nil {
				return nil, err
			}
			return db, nil
		}})
	})
}

// A backup of an agent-next data dir restores into a fresh dir, and the revocation log replayed over it
// revokes a device that was revoked after the backup was taken.
func TestNextLayoutBackupRestoreReplaysRevocation(t *testing.T) {
	useNextLayout(t)
	dir := t.TempDir()
	if _, err := security.LoadOrCreateCert(dir); err != nil {
		t.Fatal(err)
	}
	db, err := nextstore.Open(filepath.Join(dir, nextstore.DBFile))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	if err := db.AddPairingCode(nextstore.PairingCode{Hash: "h1", Expires: now + 600}, now); err != nil {
		t.Fatal(err)
	}
	spec := nextstore.DeviceSpec{ID: "d1", ClientID: "c1", Label: "phone", TokenHash: nextstore.HashToken("tok1"), PublicKey: "k", Origin: nextstore.OriginCode, Now: now}
	if _, _, err := db.PairWithCode("h1", spec); err != nil {
		t.Fatal(err)
	}
	archive, m, err := Create(dir, t.TempDir(), Options{Label: "manual", AgentVersion: "test"})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if err := db.RevokeDevice("d1"); err != nil { // after the backup: only the log knows
		t.Fatal(err)
	}
	db.Close()
	if _, err := os.Stat(filepath.Join(dir, revlog.LogFile)); err != nil {
		t.Fatalf("no revocation log beside agent-v3.db: %v", err)
	}

	target := filepath.Join(t.TempDir(), "restored")
	if _, err := Restore(archive, target); err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if _, err := os.Stat(filepath.Join(target, nextstore.DBFile)); err != nil {
		t.Fatalf("restored dir has no agent-v3.db: %v", err)
	}
	n, err := ApplyRevocationLog(target, filepath.Join(dir, revlog.LogFile), m.Created)
	if err != nil || n != 1 {
		t.Fatalf("ApplyRevocationLog = %d, %v; want 1", n, err)
	}
	rdb, err := nextstore.Open(filepath.Join(target, nextstore.DBFile))
	if err != nil {
		t.Fatal(err)
	}
	defer rdb.Close()
	if d, _ := rdb.DeviceByToken("tok1"); d == nil || !d.Revoked {
		t.Fatalf("device not revoked after restore and replay: %+v", d)
	}
}
