//go:build unix

package daemon

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/backup"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// useNextBackupLayout points the backup package at the agent-next database, as cmd/agent-next's init does for the
// real process, and restores the default after the test.
func useNextBackupLayout(t *testing.T) {
	t.Helper()
	backup.UseLayout(backup.Layout{DBFile: store.DBFile, Open: func(dir string) (backup.Replayer, error) {
		db, err := store.Open(filepath.Join(dir, store.DBFile))
		if err != nil {
			return nil, err
		}
		return db, nil
	}})
	t.Cleanup(func() {
		backup.UseLayout(backup.Layout{DBFile: "agent.db", Open: func(string) (backup.Replayer, error) {
			return nil, errors.New("legacy layout is not used in this package's tests")
		}})
	})
}

// socketCall sends one request to the daemon's local socket and returns the status and body.
func socketCall(t *testing.T, c *http.Client, method, path, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, "http://agent/v1"+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, string(b)
}

// auditRows returns the audit rows of one action as the local owner reads them.
func auditRows(t *testing.T, c *http.Client, action string) []map[string]any {
	t.Helper()
	status, body := socketCall(t, c, http.MethodGet, "/audit?limit=500", "")
	if status != http.StatusOK {
		t.Fatalf("GET /audit = %d %s", status, body)
	}
	var page struct {
		Entries []map[string]any `json:"entries"`
	}
	if err := json.Unmarshal([]byte(body), &page); err != nil {
		t.Fatalf("audit body %s: %v", body, err)
	}
	var out []map[string]any
	for _, e := range page.Entries {
		if e["action"] == action {
			out = append(out, e)
		}
	}
	return out
}

// FR-14, SR-6: a real daemon takes a manual snapshot on the local socket. The archive is owner-only (0600), the
// answer names the file and not a path, one audit row follows, and a second call in the same second is 409.
func TestLocalSocketTakesAnOwnerOnlyBackup(t *testing.T) {
	useNextBackupLayout(t)
	dir := newFloorDir(t)
	c := floorDaemon(t, dir)
	status, body := socketCall(t, c, http.MethodPost, "/system/backups", "")
	if status != http.StatusCreated {
		t.Fatalf("POST /system/backups = %d %s", status, body)
	}
	var info api.BackupInfo
	if err := json.Unmarshal([]byte(body), &info); err != nil || info.Name == "" || strings.ContainsAny(info.Name, `/\`) || info.Size <= 0 {
		t.Fatalf("backup info %s: %v", body, err)
	}
	if strings.Contains(body, dir) {
		t.Fatalf("the answer names the data dir: %s", body)
	}
	fi, err := os.Stat(filepath.Join(dir, "backups", info.Name))
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("archive mode = %o, want 600", fi.Mode().Perm())
	}
	if rows := auditRows(t, c, "backup_created"); len(rows) != 1 || rows[0]["target"] != info.Name {
		t.Fatalf("audit rows = %v", rows)
	}
	// The status route reports it (the local owner reads it on the socket).
	if status, body := socketCall(t, c, http.MethodGet, "/system/backups", ""); status != http.StatusOK || !strings.Contains(body, "manual") {
		t.Fatalf("GET /system/backups = %d %s", status, body)
	}
}

// FR-13: the local owner adds an account over the daemon; the password is stored hashed, never in the audit row.
func TestLocalSocketAddsAnAccountWithoutLeakingThePassword(t *testing.T) {
	dir := newFloorDir(t)
	c := floorDaemon(t, dir)
	const pw = "a long enough password"
	status, body := socketCall(t, c, http.MethodPost, "/users", `{"username":"kid","password":"`+pw+`"}`)
	if status != http.StatusCreated {
		t.Fatalf("POST /users = %d %s", status, body)
	}
	if status, body := socketCall(t, c, http.MethodPost, "/users", `{"username":"kid","password":"`+pw+`"}`); status != http.StatusConflict || strings.Contains(body, pw) {
		t.Fatalf("second POST /users = %d %s", status, body)
	}
	_, list := socketCall(t, c, http.MethodGet, "/users", "")
	if !strings.Contains(list, `"kid"`) || strings.Contains(list, pw) || strings.Contains(list, "argon") {
		t.Fatalf("GET /users = %s", list)
	}
	if added, failed := auditRows(t, c, "user_added"), auditRows(t, c, "user_add_failed"); len(added) != 1 || len(failed) != 1 {
		t.Fatalf("audit rows: added %v failed %v", added, failed)
	}
	_, all := socketCall(t, c, http.MethodGet, "/audit?limit=500", "")
	if strings.Contains(all, pw) {
		t.Fatalf("the audit log holds the password: %s", all)
	}
}

// FR-14: without a launcher install root the update steps that write answer 501 and leave one audit row.
func TestLocalSocketUpdateStageWithoutALauncherRoot(t *testing.T) {
	t.Setenv("RFE_BUNDLE_ROOT", "")
	dir := newFloorDir(t)
	c := floorDaemon(t, dir)
	if status, body := socketCall(t, c, http.MethodPost, "/system/update/stage", ""); status != http.StatusNotImplemented {
		t.Fatalf("stage = %d %s", status, body)
	}
	if status, body := socketCall(t, c, http.MethodPost, "/system/update/apply", `{"version":"99.0.0"}`); status != http.StatusNotImplemented {
		t.Fatalf("apply = %d %s", status, body)
	}
	if rows := auditRows(t, c, "system_update"); len(rows) != 2 {
		t.Fatalf("audit rows = %v", rows)
	}
}

// The update root is refused inside the data dir and where live data files sit, and a stage config carries the data
// dir, so a release's higher client floor is raised by hostupdate.Stage (FR-12).
func TestUpdateRootGuardAndFloorWiring(t *testing.T) {
	data := newFloorDir(t)
	inside := filepath.Join(data, "launcher")
	for _, root := range []string{"", data, inside} {
		u := &updateAdapter{dataDir: data, installed: "1.0.0", root: root}
		if _, err := u.guardRoot(); !errors.Is(err, api.ErrUpdateNoLauncher) {
			t.Fatalf("root %q: err = %v, want ErrUpdateNoLauncher", root, err)
		}
	}
	other := newFloorDir(t)
	if err := os.WriteFile(filepath.Join(other, store.DBFile), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := (&updateAdapter{dataDir: data, root: other}).guardRoot(); !errors.Is(err, api.ErrUpdateNoLauncher) {
		t.Fatalf("a root with live data: err = %v", err)
	}
	clean := newFloorDir(t)
	if got, err := (&updateAdapter{dataDir: data, root: clean}).guardRoot(); err != nil || got != clean {
		t.Fatalf("clean root = %q, %v", got, err)
	}
	if cfg := (&updateAdapter{dataDir: data, installed: "1.0.0"}).config(false); cfg.DataDir != data || cfg.Installed != "1.0.0" || cfg.ManifestURL != "" {
		t.Fatalf("stage config = %+v: the data dir must be set so the floor is raised, and the manifest left to the compiled default", cfg)
	}
}
