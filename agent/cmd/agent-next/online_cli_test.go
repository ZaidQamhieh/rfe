package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	osuser "os/user"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
	"github.com/ZaidQamhieh/rfe/agent/internal/launcher"
	"github.com/ZaidQamhieh/rfe/agent/internal/localclient"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/legacyimport"
)

// auditRow is the part of an audit entry these tests read.
type auditRow struct {
	Action string `json:"action"`
	Actor  string `json:"actor"`
	Target string `json:"target"`
}

// stoppedDir is an imported old data directory with no daemon on it, and the id of one live device.
func stoppedDir(t *testing.T) (dir, deviceID string) {
	t.Helper()
	f, _ := oldAgentDir(t)
	importOld(t, f.DataDir)
	for _, d := range f.Expected.Devices {
		if d.Authenticates && !d.Revoked && !d.ViaLogin {
			return f.DataDir, d.ID
		}
	}
	t.Fatal("the fixture has no live phone device")
	return "", ""
}

// auditRows reads the audit log of a stopped data directory through --offline.
func auditRows(t *testing.T, dir string) []auditRow {
	t.Helper()
	code, out, errOut := cli(cmdAudit, "--"+flagOffline, "-"+flagJSON, "-"+flagCount, "500", "-"+flagData, dir)
	if code != exitOK {
		t.Fatalf("audit --offline: exit %d, stderr %q", code, errOut)
	}
	var rows []auditRow
	if err := json.Unmarshal([]byte(out), &rows); err != nil {
		t.Fatalf("audit printed %q: %v", out, err)
	}
	return rows
}

// TestCLINoFallbackWhileStarting: the data-dir lock is held (a daemon is starting) and its socket is not there yet.
// Every online command, read or write, exits 76 and does not open the database: the files are byte for byte the
// same, and no audit row is added.
func TestCLINoFallbackWhileStarting(t *testing.T) {
	dir, id := stoppedDir(t)
	rowsBefore := len(auditRows(t, dir))
	l, err := datalock.TryAcquire(dir, datalock.Options{})
	if err != nil {
		t.Fatal(err)
	}
	before := dirState(t, dir)
	for _, args := range [][]string{
		{cmdRevoke, id},
		{cmdRemove, id},
		{cmdAllow, id, "none"},
		{cmdReadOnly, id, wordOn},
		{cmdApps, id, wordOn, wordOn},
		{cmdJail, id, ""},
		{cmdAppsPolicy, wordSet, wordOn},
		{cmdPair, pairAccept, "some-request"},
		{cmdPair, pairReject, "some-request"},
		{cmdPair, "-" + flagJSON},
		{cmdPair, pairRequests},
		{cmdDevices},
		{cmdAudit},
	} {
		code, out, errOut := cli(append(args, "-"+flagData, dir)...)
		if code != launcher.ExitDataLocked || !strings.Contains(errOut, msgDaemonBusy) {
			t.Errorf("%v: exit %d, stderr %q; want exit %d and %q", args, code, errOut, launcher.ExitDataLocked, msgDaemonBusy)
		}
		if out != "" {
			t.Errorf("%v printed %q while the data dir is locked", args, out)
		}
	}
	if after := dirState(t, dir); !reflect.DeepEqual(before, after) {
		t.Errorf("the data dir changed while it was locked and had no socket:\nbefore %v\nafter  %v", before, after)
	}
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	if rows := auditRows(t, dir); len(rows) != rowsBefore {
		t.Errorf("audit rows went from %d to %d", rowsBefore, len(rows))
	}
}

// TestCLIDaemonDownNamesOfflineAndWritesNothing: no daemon and no lock holder. Reads and writes fail with a message
// that names --offline, and leave the directory as it was.
func TestCLIDaemonDownNamesOfflineAndWritesNothing(t *testing.T) {
	dir, id := stoppedDir(t)
	before := dirState(t, dir)
	for _, args := range [][]string{
		{cmdDevices}, {cmdAudit}, {cmdRevoke, id}, {cmdRemove, id}, {cmdAllow, id, "none"}, {cmdReadOnly, id, wordOn},
		{cmdApps, id, wordOn, wordOn}, {cmdJail, id, ""}, {cmdAppsPolicy}, {cmdPair, pairRequests},
		{cmdPair, pairAccept}, {cmdPair, "-" + flagJSON},
	} {
		code, out, errOut := cli(append(args, "-"+flagData, dir)...)
		if code != exitFail || out != "" || !strings.Contains(errOut, "--"+flagOffline) {
			t.Errorf("%v: exit %d, stdout %q, stderr %q; want exit %d, no stdout and a message naming --%s",
				args, code, out, errOut, exitFail, flagOffline)
		}
	}
	if after := dirState(t, dir); !reflect.DeepEqual(before, after) {
		t.Errorf("a command without a daemon changed the data dir")
	}
}

// TestCLIOfflineWriteIsAuditedWithTheOSUser: --offline writes under the lock, and the audit row names offline:<uid>.
func TestCLIOfflineWriteIsAuditedWithTheOSUser(t *testing.T) {
	dir, id := stoppedDir(t)
	if code, _, errOut := cli(cmdRevoke, id, "--"+flagOffline, "-"+flagData, dir); code != exitOK {
		t.Fatalf("revoke --offline: exit %d, stderr %q", code, errOut)
	}
	u, err := osuser.Current()
	if err != nil {
		t.Skipf("no current user: %v", err)
	}
	want := "offline:" + u.Uid
	for _, r := range auditRows(t, dir) {
		if strings.Contains(r.Action, "revoke") && r.Target == id {
			if r.Actor != want {
				t.Errorf("revoke audited as %q, want %q", r.Actor, want)
			}
			return
		}
	}
	t.Errorf("no revoke row for %s in the audit log", id)
}

// TestCLIOfflineRefusesWhileTheLockIsHeld: --offline never opens a database an agent holds, for a write, a read or a
// pair; the answer is exit 76 and nothing changes.
func TestCLIOfflineRefusesWhileTheLockIsHeld(t *testing.T) {
	dir, id := stoppedDir(t)
	l, err := datalock.TryAcquire(dir, datalock.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	before := dirState(t, dir)
	for _, args := range [][]string{{cmdRevoke, id}, {cmdDevices}, {cmdPair, "-" + flagJSON}} {
		code, _, errOut := cli(append(args, "--"+flagOffline, "-"+flagData, dir)...)
		wantLockedExit(t, strings.Join(args, " ")+" --offline", code, errOut)
	}
	if after := dirState(t, dir); !reflect.DeepEqual(before, after) {
		t.Errorf("--offline changed a locked data dir")
	}
}

// TestCLIOfflinePairRefusesARunningDaemon: with a daemon up, --offline pair exits 76 instead of minting through the
// live branch.
func TestCLIOfflinePairRefusesARunningDaemon(t *testing.T) {
	r := newRig(t)
	code, out, errOut := r.admin(cmdPair, "-"+flagJSON, "--"+flagOffline)
	if code != launcher.ExitDataLocked || out != "" {
		t.Errorf("pair --offline on a running agent: exit %d, stdout %q, stderr %q; want exit %d", code, out, errOut, launcher.ExitDataLocked)
	}
}

// TestCLIPairAddrNeedsOffline: the running daemon chooses the address in the QR, so -addr alone is a usage error.
func TestCLIPairAddrNeedsOffline(t *testing.T) {
	dir, _ := stoppedDir(t) // the check comes before any dial, so no daemon is needed
	code, out, errOut := cli(cmdPair, "-"+flagJSON, "-"+flagAddr, otherListenAddr, "-"+flagData, dir)
	if code != exitUsage || out != "" || !strings.Contains(errOut, "--"+flagOffline) {
		t.Errorf("pair -addr online: exit %d, stdout %q, stderr %q; want exit %d naming --%s", code, out, errOut, exitUsage, flagOffline)
	}
}

// qrClosedRow is the pair.qr_closed audit row of the rig's daemon, if there is one.
func (r *rig) qrClosedRow(t *testing.T) (auditRow, bool) {
	t.Helper()
	var rows []auditRow
	if err := json.Unmarshal([]byte(r.mustAdmin(t, cmdAudit, "-"+flagJSON, "-"+flagCount, "50")), &rows); err != nil {
		t.Fatal(err)
	}
	for _, e := range rows {
		if e.Action == "pair.qr_closed" {
			return e, true
		}
	}
	return auditRow{}, false
}

// TestCLIOnlinePairJSONLeavesTheQRLive: pair -json goes through the daemon and prints the code, but does not close
// the QR: it stays live after the command exits, and the caller ends it with DELETE /pairing/qr (the owner's rule for
// the desktop dialog and any -json or piped caller), which the daemon's audit log records as the local owner.
func TestCLIOnlinePairJSONLeavesTheQRLive(t *testing.T) {
	r := newRig(t)
	var m map[string]any
	if err := json.Unmarshal([]byte(r.mustAdmin(t, cmdPair, "-"+flagJSON)), &m); err != nil {
		t.Fatal(err)
	}
	if code, _ := m["pairingCode"].(string); code == "" {
		t.Fatalf("no pairingCode in %v", m)
	}
	if e, ok := r.qrClosedRow(t); ok {
		t.Fatalf("pair -json closed the QR itself (%+v); it must stay live after the command exits", e)
	}
	c := localclient.New(r.dir)
	defer c.Close()
	if err := c.Do(context.Background(), http.MethodDelete, api.PathPrefix+"/pairing/qr", nil, nil); err != nil {
		t.Fatalf("DELETE /pairing/qr: %v", err)
	}
	e, ok := r.qrClosedRow(t)
	if !ok {
		t.Fatal("no pair.qr_closed audit row after DELETE /pairing/qr: the QR was not live after pair -json")
	}
	if !strings.HasPrefix(e.Actor, "local:") {
		t.Errorf("QR closed by %q, want a local:<user> actor", e.Actor)
	}
}

// TestCLIOfflineAuditFailureAfterACommittedWriteFails: an offline command whose change was committed but whose audit
// row could not be written exits non-zero and says so on stderr; the change itself stands.
func TestCLIOfflineAuditFailureAfterACommittedWriteFails(t *testing.T) {
	dir, id := stoppedDir(t)
	db, err := sql.Open("sqlite", filepath.Join(dir, legacyimport.NewDBName))
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TRIGGER refuse_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'audit refused'); END`)
	if cerr := db.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		t.Fatal(err)
	}
	code, _, errOut := cli(cmdRevoke, id, "--"+flagOffline, "-"+flagData, dir)
	if code != exitFail || !strings.Contains(errOut, "change saved, audit row failed") {
		t.Fatalf("revoke --offline with a failing audit log: exit %d, stderr %q; want exit %d naming %q", code, errOut, exitFail, "change saved, audit row failed")
	}
	_, out, errOut := cli(cmdDevices, "--"+flagOffline, "-"+flagJSON, "-"+flagData, dir)
	var rows []adminDeviceRow
	if err := json.Unmarshal([]byte(out), &rows); err != nil {
		t.Fatalf("devices --offline printed %q (stderr %q): %v", out, errOut, err)
	}
	for _, d := range rows {
		if d.ID == id {
			if !d.Revoked {
				t.Errorf("device %s is not revoked: the failed audit row must not undo the change", id)
			}
			return
		}
	}
	t.Errorf("device %s is gone from %v", id, rows)
}

// TestCLIOnlineDevicesKeepsTheFrozenKeys: devices -json through the daemon still has the canBrowse family of keys
// and every key of the API device.
func TestCLIOnlineDevicesKeepsTheFrozenKeys(t *testing.T) {
	r := newRig(t)
	var rows []map[string]any
	if err := json.Unmarshal([]byte(r.mustAdmin(t, cmdDevices, "-"+flagJSON)), &rows); err != nil || len(rows) == 0 {
		t.Fatalf("devices -json: %v, %d rows", err, len(rows))
	}
	want := []string{
		"id", "label", "created", "lastSeen", "revoked", "current", "lastAddress", "lastVersion", "jailRoot", "readOnly",
		"viewApps", "launchApps", "browse", "download", "upload", "modify", "delete", "share", "wake", "viaLogin",
		"canBrowse", "canDownload", "canUpload", "canModify", "canDelete", "canShare",
	}
	for _, row := range rows {
		var missing []string
		for _, k := range want {
			if _, ok := row[k]; !ok {
				missing = append(missing, k)
			}
		}
		sort.Strings(missing)
		if len(missing) > 0 {
			t.Errorf("device %v lost keys %v", row["id"], missing)
		}
	}
}
