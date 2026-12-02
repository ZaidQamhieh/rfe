package store

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/revlog"
)

// A revoke and a delete each leave a line in the log beside the database, and replaying that log onto a
// copy that still has the device revokes or removes it again without adding lines.
func TestRevocationLogRecordsAndReplays(t *testing.T) {
	db, path := openTemp(t)
	dir := filepath.Dir(path)
	for _, id := range []string{"d1", "d2"} {
		pwAddCode(t, db, "h-"+id, PairingCode{})
		if _, _, err := db.PairWithCode("h-"+id, pwSpec(id, "c-"+id, "tok-"+id)); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.RevokeDevice("d1"); err != nil {
		t.Fatal(err)
	}
	if err := db.DeleteDevice("d2"); err != nil {
		t.Fatal(err)
	}
	logPath := filepath.Join(dir, revlog.LogFile)
	got, err := revlog.Read(logPath)
	if err != nil || len(got) != 2 || got[0].Kind != revlog.KindRevoke || got[0].DeviceID != "d1" || got[1].Kind != revlog.KindRemove || got[1].DeviceID != "d2" {
		t.Fatalf("log = %+v, %v", got, err)
	}

	// A "restored" database that still has both devices alive.
	rdb, rpath := openTemp(t)
	for _, id := range []string{"d1", "d2"} {
		pwAddCode(t, rdb, "h-"+id, PairingCode{})
		if _, _, err := rdb.PairWithCode("h-"+id, pwSpec(id, "c-"+id, "tok-"+id)); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 2; i++ { // replaying twice changes nothing more
		for _, e := range got {
			if err := rdb.ReplayRevocation(e.DeviceID, e.Kind); err != nil {
				t.Fatalf("replay %+v: %v", e, err)
			}
		}
	}
	if d, _ := rdb.DeviceByToken("tok-d1"); d == nil || !d.Revoked {
		t.Fatalf("d1 not revoked after replay: %+v", d)
	}
	if d, _ := rdb.DeviceByToken("tok-d2"); d != nil {
		t.Fatalf("d2 still present after replay: %+v", d)
	}
	if lines, _ := revlog.Read(filepath.Join(filepath.Dir(rpath), revlog.LogFile)); len(lines) != 0 {
		t.Fatalf("replay wrote log lines: %+v", lines)
	}
}

// A revocation whose log line cannot be written is refused, and the device keeps its access.
func TestRevocationRefusedWhenItsLogLineCannotBeWritten(t *testing.T) {
	db, path := openTemp(t)
	dir := filepath.Dir(path)
	pwAddCode(t, db, "h-d1", PairingCode{})
	if _, _, err := db.PairWithCode("h-d1", pwSpec("d1", "c-d1", "tok-d1")); err != nil {
		t.Fatal(err)
	}
	// A directory where the log file goes makes the append fail.
	if err := os.Mkdir(filepath.Join(dir, revlog.LogFile), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := db.RevokeDevice("d1"); err == nil {
		t.Fatal("RevokeDevice succeeded without its revocation log line")
	}
	var revoked int
	if err := db.db.QueryRow(`SELECT revoked FROM devices WHERE id=?`, "d1").Scan(&revoked); err != nil || revoked != 0 {
		t.Fatalf("d1 revoked=%d after its log line failed (%v)", revoked, err)
	}
}
