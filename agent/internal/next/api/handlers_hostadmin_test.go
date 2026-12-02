package api_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

const (
	newAccountName     = "kid"
	newAccountPassword = "brand-new-password-1"
)

// fakeAccounts records the accounts it was asked to create and knows one owner password.
type fakeAccounts struct {
	mu      sync.Mutex
	created map[string]string
	checks  int
}

// CreateAccount stores the account, or reports a taken name.
func (f *fakeAccounts) CreateAccount(username, password string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, ok := f.created[username]; ok || username == "owner" {
		return store.ErrUsernameTaken
	}
	if f.created == nil {
		f.created = map[string]string{}
	}
	f.created[username] = password
	return nil
}

// CheckPassword accepts the rig owner's password only.
func (f *fakeAccounts) CheckPassword(username, password, remote string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.checks++
	return username == "owner" && password == testPassword, nil
}

func (f *fakeAccounts) createdCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.created)
}

// fakeTaker is a BackupTaker with a scripted result.
type fakeTaker struct {
	err   error
	calls int
}

// TakeBackup returns the scripted result.
func (f *fakeTaker) TakeBackup() (api.BackupInfo, error) {
	f.calls++
	if f.err != nil {
		return api.BackupInfo{}, f.err
	}
	return api.BackupInfo{Name: "rfe-backup-manual-20260101T000000Z.tar.gz", Size: 123, Created: 1767225600}, nil
}

// fakeUpdater is an UpdateService with a scripted error that counts its calls.
type fakeUpdater struct {
	err                  error
	checks, stages, apps int
	lastVersion          string
	lastForce            bool
}

// Check counts the call.
func (f *fakeUpdater) Check(context.Context) (api.UpdateInfo, error) {
	f.checks++
	return api.UpdateInfo{Installed: "1.0.0", Available: true, Version: "1.1.0", Released: 1, Size: 9}, f.err
}

// Stage counts the call.
func (f *fakeUpdater) Stage(_ context.Context, force bool) (api.UpdateStaged, error) {
	f.stages++
	f.lastForce = force
	return api.UpdateStaged{Version: "1.1.0", TrialRan: true, MinClientAPI: 4}, f.err
}

// Apply counts the call.
func (f *fakeUpdater) Apply(_ context.Context, version string, force bool) (api.UpdateApplied, error) {
	f.apps++
	f.lastVersion, f.lastForce = version, force
	return api.UpdateApplied{Version: version, Pending: true, RestartRequired: true}, f.err
}

func optionOn() bool { return true }

// fromSource makes the request come from another address, so it has its own limiter bucket.
func fromSource(addr string) opt { return func(r *http.Request) { r.RemoteAddr = addr + ":4000" } }

// rowsOf returns the audit rows of one action.
func rowsOf(h *hostRig, action string) []audit.Entry {
	var out []audit.Entry
	for _, e := range h.auditEntries() {
		if e.Action == action {
			out = append(out, e)
		}
	}
	return out
}

// noSecretIn fails when any audit row holds one of the secrets.
func noSecretIn(t *testing.T, h *hostRig, secrets ...string) {
	t.Helper()
	raw, err := json.Marshal(h.auditEntries())
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range secrets {
		if strings.Contains(string(raw), s) {
			t.Fatalf("an audit row holds a secret %q: %s", s, raw)
		}
	}
}

func addUserBody(current string) map[string]any {
	b := map[string]any{"username": newAccountName, "password": newAccountPassword}
	if current != "" {
		b["currentPassword"] = current
	}
	return b
}

// TestAddUserAsLocalOwner (FR-13): the local owner adds an account without a token or a password re-entry; one
// audit row under local:<uid>, no password in it.
func TestAddUserAsLocalOwner(t *testing.T) {
	acc := &fakeAccounts{}
	h := newHostRig(t, func(s *api.HostServices) { s.Accounts = acc })
	before := len(h.auditEntries())
	res := h.do(http.MethodPost, "/users", "", addUserBody(""), asLocal(localUser))
	if res.Code != http.StatusCreated {
		t.Fatalf("local add = %d %s", res.Code, res.Body.String())
	}
	var u api.UserJSON
	res.json(t, &u)
	if u.Username != newAccountName || acc.created[newAccountName] != newAccountPassword {
		t.Fatalf("created %+v, accounts %v", u, acc.created)
	}
	rows := rowsOf(h, audit.ActionUserAdded)
	if len(rows) != 1 || rows[0].Actor != "local:"+localUser || rows[0].Target != newAccountName || len(h.auditEntries()) != before+1 {
		t.Fatalf("audit rows = %+v", h.auditEntries())
	}
	noSecretIn(t, h, newAccountPassword, testPassword)
}

// TestAddUserOverHTTPSIsRefusedWhileTheOptionIsOff (FR-13, fail closed): an owner device with the right password is
// refused while the account option is off or unset; nothing is created; the refusal is one audited row.
func TestAddUserOverHTTPSIsRefusedWhileTheOptionIsOff(t *testing.T) {
	for name, opt := range map[string]func() bool{"unset": nil, "off": func() bool { return false }} {
		t.Run(name, func(t *testing.T) {
			acc := &fakeAccounts{}
			h := newHostRig(t, func(s *api.HostServices) { s.Accounts, s.AccountOption = acc, opt })
			h.do(http.MethodPost, "/users", h.admin, addUserBody(testPassword)).wantError(t, 403, "FORBIDDEN")
			if acc.createdCount() != 0 || acc.checks != 0 {
				t.Fatalf("a refused call reached the account service: %+v", acc)
			}
			if rows := rowsOf(h, audit.ActionUserAddFailed); len(rows) != 1 {
				t.Fatalf("audit rows = %+v", h.auditEntries())
			}
			noSecretIn(t, h, newAccountPassword, testPassword)
		})
	}
}

// TestAddUserOverHTTPSNeedsAnOwnerDeviceAndItsPassword (FR-13): with the option on, a plain device is refused by the
// admin tier, a missing or wrong current password is refused, and the right one adds the account.
func TestAddUserOverHTTPSNeedsAnOwnerDeviceAndItsPassword(t *testing.T) {
	acc := &fakeAccounts{}
	h := newHostRig(t, func(s *api.HostServices) { s.Accounts, s.AccountOption = acc, optionOn })
	h.do(http.MethodPost, "/users", h.dev, addUserBody(testPassword)).wantError(t, 403, "FORBIDDEN")
	h.do(http.MethodPost, "/users", "", addUserBody(testPassword)).wantError(t, 401, "UNAUTHORIZED")
	h.do(http.MethodPost, "/users", h.admin, addUserBody("")).wantError(t, 400, "BAD_REQUEST")
	h.do(http.MethodPost, "/users", h.admin, addUserBody("not the password")).wantError(t, 401, "INVALID_CREDENTIALS")
	if acc.createdCount() != 0 {
		t.Fatalf("a refused call created an account: %v", acc.created)
	}
	if res := h.do(http.MethodPost, "/users", h.admin, addUserBody(testPassword)); res.Code != http.StatusCreated {
		t.Fatalf("owner add = %d %s", res.Code, res.Body.String())
	}
	if acc.created[newAccountName] != newAccountPassword {
		t.Fatalf("accounts = %v", acc.created)
	}
	if len(rowsOf(h, audit.ActionUserAdded)) != 1 || len(rowsOf(h, audit.ActionUserAddFailed)) != 2 {
		t.Fatalf("audit rows = %+v", h.auditEntries())
	}
	noSecretIn(t, h, newAccountPassword, testPassword, "not the password")
}

// TestAddUserOverHTTPSIsLimitedPerSource (FR-13): the sixth try in a minute from one address is 429, another
// address has its own budget, and the local owner is not counted.
func TestAddUserOverHTTPSIsLimitedPerSource(t *testing.T) {
	acc := &fakeAccounts{}
	h := newHostRig(t, func(s *api.HostServices) { s.Accounts, s.AccountOption = acc, optionOn })
	bad := addUserBody("wrong password")
	for i := 0; i < 5; i++ {
		h.do(http.MethodPost, "/users", h.admin, bad, fromSource("198.51.100.7")).wantError(t, 401, "INVALID_CREDENTIALS")
	}
	h.do(http.MethodPost, "/users", h.admin, bad, fromSource("198.51.100.7")).wantError(t, 429, "RATE_LIMITED")
	// The limit holds for a correct password too: it counts tries, not failures.
	h.do(http.MethodPost, "/users", h.admin, addUserBody(testPassword), fromSource("198.51.100.7")).wantError(t, 429, "RATE_LIMITED")
	if res := h.do(http.MethodPost, "/users", h.admin, addUserBody(testPassword), fromSource("198.51.100.8")); res.Code != http.StatusCreated {
		t.Fatalf("another source = %d %s", res.Code, res.Body.String())
	}
	for i := 0; i < 7; i++ {
		h.do(http.MethodPost, "/users", "", map[string]any{"username": "u" + string(rune('a'+i)), "password": newAccountPassword}, asLocal(localUser))
	}
	if acc.createdCount() != 8 {
		t.Fatalf("accounts = %v, want the one remote and seven local", acc.created)
	}
}

// TestAddUserValidatesTheNewAccount: a short password, a name with a control character and a taken name are refused.
func TestAddUserValidatesTheNewAccount(t *testing.T) {
	acc := &fakeAccounts{}
	h := newHostRig(t, func(s *api.HostServices) { s.Accounts = acc })
	local := asLocal(localUser)
	h.do(http.MethodPost, "/users", "", map[string]any{"username": "kid", "password": "short"}, local).wantError(t, 400, "BAD_REQUEST")
	h.do(http.MethodPost, "/users", "", map[string]any{"username": "ki\nd", "password": newAccountPassword}, local).wantError(t, 400, "BAD_REQUEST")
	h.do(http.MethodPost, "/users", "", map[string]any{"username": " kid", "password": newAccountPassword}, local).wantError(t, 400, "BAD_REQUEST")
	h.do(http.MethodPost, "/users", "", map[string]any{"username": strings.Repeat("a", 129), "password": newAccountPassword}, local).wantError(t, 400, "BAD_REQUEST")
	h.do(http.MethodPost, "/users", "", map[string]any{"username": "kid", "password": strings.Repeat("p", 73)}, local).wantError(t, 400, "BAD_REQUEST")
	h.do(http.MethodPost, "/users", "", map[string]any{"username": "owner", "password": newAccountPassword}, local).wantError(t, 409, "USERNAME_TAKEN")
	if acc.createdCount() != 0 {
		t.Fatalf("accounts = %v", acc.created)
	}
	if n := len(rowsOf(h, audit.ActionUserAddFailed)); n != 6 {
		t.Fatalf("failed rows = %d, want one per call", n)
	}
}

// TestBackupRoutesAreLocalOwnerOnly (FR-14, SR-6): a remote owner device, a plain device and an unauthenticated
// caller get no snapshot and no status; the local owner gets both; one audit row per snapshot.
func TestBackupRoutesAreLocalOwnerOnly(t *testing.T) {
	taker := &fakeTaker{}
	h := newHostRig(t, func(s *api.HostServices) { s.Snapshots, s.Backups = taker, fakeStatus{} })
	for _, tok := range []string{h.admin, h.dev} {
		h.do(http.MethodPost, "/system/backups", tok, nil).wantError(t, 403, "FORBIDDEN")
		h.do(http.MethodPost, "/system/backups", tok, nil, fromThisComputer).wantError(t, 403, "FORBIDDEN")
		h.do(http.MethodGet, "/system/backups", tok, nil).wantError(t, 403, "FORBIDDEN")
	}
	h.do(http.MethodPost, "/system/backups", "", nil).wantError(t, 401, "UNAUTHORIZED")
	if taker.calls != 0 || len(rowsOf(h, audit.ActionBackupCreated)) != 0 {
		t.Fatalf("a refused call took a backup (%d calls)", taker.calls)
	}
	res := h.do(http.MethodPost, "/system/backups", "", nil, asLocal(localUser))
	if res.Code != http.StatusCreated {
		t.Fatalf("local backup = %d %s", res.Code, res.Body.String())
	}
	var info api.BackupInfo
	res.json(t, &info)
	if info.Name == "" || strings.ContainsAny(info.Name, `/\`) || info.Size != 123 {
		t.Fatalf("backup info = %+v", info)
	}
	if res := h.do(http.MethodGet, "/system/backups", "", nil, asLocal(localUser)); res.Code != http.StatusOK {
		t.Fatalf("local status = %d %s", res.Code, res.Body.String())
	}
	rows := rowsOf(h, audit.ActionBackupCreated)
	if len(rows) != 1 || rows[0].Actor != "local:"+localUser || rows[0].Target != info.Name {
		t.Fatalf("audit rows = %+v", h.auditEntries())
	}
}

// fakeStatus is a BackupStatus with a fixed body.
type fakeStatus struct{}

// Report returns a fixed body.
func (fakeStatus) Report() (any, error) { return map[string]any{"backups": []any{}}, nil }

// TestBackupFailuresAreAuditedAndMapped: a busy taker is 409 and any other failure is the fixed 500, each with
// exactly one backup_failed row and no cause in the body.
func TestBackupFailuresAreAuditedAndMapped(t *testing.T) {
	taker := &fakeTaker{err: api.ErrBackupBusy}
	h := newHostRig(t, func(s *api.HostServices) { s.Snapshots = taker })
	local := asLocal(localUser)
	h.do(http.MethodPost, "/system/backups", "", nil, local).wantError(t, 409, "CONFLICT")
	taker.err = errors.New("open /home/secret/path: disk full")
	res := h.do(http.MethodPost, "/system/backups", "", nil, local)
	res.wantError(t, 500, "INTERNAL")
	if strings.Contains(res.Body.String(), "secret") {
		t.Fatalf("the cause leaked: %s", res.Body.String())
	}
	if n := len(rowsOf(h, audit.ActionBackupFailed)); n != 2 {
		t.Fatalf("failed rows = %d", n)
	}
	noSecretIn(t, h, "secret")
}

// TestUpdateRoutesDoNotExistOverHTTPS (FR-14, SR-6): every non-socket caller gets 404 before any credential is
// read, and the service is not called; the local owner gets the answer, one audit row per step.
func TestUpdateRoutesDoNotExistOverHTTPS(t *testing.T) {
	up := &fakeUpdater{}
	h := newHostRig(t, func(s *api.HostServices) { s.Update = up })
	for _, p := range []string{"/system/update/check", "/system/update/stage", "/system/update/apply"} {
		for _, tok := range []string{"", h.dev, h.admin} {
			h.do(http.MethodPost, p, tok, map[string]any{"version": "1.1.0"}).wantError(t, 404, "NOT_FOUND")
			h.do(http.MethodPost, p, tok, map[string]any{"version": "1.1.0"}, fromThisComputer).wantError(t, 404, "NOT_FOUND")
		}
	}
	if up.checks+up.stages+up.apps != 0 || len(rowsOf(h, audit.ActionSystemUpdate)) != 0 {
		t.Fatalf("an HTTPS call reached the update service: %+v", up)
	}
	local := asLocal(localUser)
	if res := h.do(http.MethodPost, "/system/update/check", "", nil, local); res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"version":"1.1.0"`) {
		t.Fatalf("local check = %d %s", res.Code, res.Body.String())
	}
	if res := h.do(http.MethodPost, "/system/update/stage", "", map[string]any{"force": true}, local); res.Code != http.StatusOK || !up.lastForce || !strings.Contains(res.Body.String(), `"minClientApi":4`) {
		t.Fatalf("local stage = %d %s", res.Code, res.Body.String())
	}
	if res := h.do(http.MethodPost, "/system/update/stage", "", nil, local); res.Code != http.StatusOK || up.lastForce {
		t.Fatalf("local stage without a body = %d %s", res.Code, res.Body.String())
	}
	if res := h.do(http.MethodPost, "/system/update/apply", "", map[string]any{"version": "1.1.0"}, local); res.Code != http.StatusOK || up.lastVersion != "1.1.0" {
		t.Fatalf("local apply = %d %s", res.Code, res.Body.String())
	}
	h.do(http.MethodPost, "/system/update/apply", "", map[string]any{}, local).wantError(t, 400, "BAD_REQUEST")
	rows := rowsOf(h, audit.ActionSystemUpdate)
	targets := map[string]int{}
	for _, r := range rows {
		targets[r.Target]++
		if r.Actor != "local:"+localUser {
			t.Fatalf("actor = %q", r.Actor)
		}
	}
	if len(rows) != 4 || targets["check"] != 1 || targets["stage"] != 2 || targets["apply"] != 1 {
		t.Fatalf("audit rows = %+v", rows)
	}
}

// TestUpdateErrorsAreMappedAndAudited: busy and transfer conflicts are 409, no launcher is 501, a refusal is 400,
// anything else the fixed 500 without its cause; each failed step leaves one row.
func TestUpdateErrorsAreMappedAndAudited(t *testing.T) {
	up := &fakeUpdater{}
	h := newHostRig(t, func(s *api.HostServices) { s.Update = up })
	local := asLocal(localUser)
	cases := []struct {
		err    error
		status int
		code   string
	}{
		{api.ErrUpdateBusy, 409, "CONFLICT"},
		{api.ErrTransfersBusy, 409, "CONFLICT"},
		{api.ErrUpdateNoLauncher, 501, "NOT_IMPLEMENTED"},
		{api.ErrUpdateRefused, 400, "BAD_REQUEST"},
		{errors.New("dial https://updates.example/secret-token: refused"), 500, "INTERNAL"},
	}
	for _, c := range cases {
		up.err = c.err
		res := h.do(http.MethodPost, "/system/update/check", "", nil, local)
		res.wantError(t, c.status, c.code)
		if strings.Contains(res.Body.String(), "secret-token") {
			t.Fatalf("the cause leaked: %s", res.Body.String())
		}
	}
	if n := len(rowsOf(h, audit.ActionSystemUpdate)); n != len(cases) {
		t.Fatalf("audit rows = %d, want %d", n, len(cases))
	}
	noSecretIn(t, h, "secret-token")
}

// TestHostAdminRoutesAnswer501WithoutTheirService: a build without the service still starts and says so.
func TestHostAdminRoutesAnswer501WithoutTheirService(t *testing.T) {
	h := newHostRig(t, nil)
	local := asLocal(localUser)
	for _, p := range []string{"/users", "/system/backups", "/system/update/check", "/system/update/stage"} {
		h.do(http.MethodPost, p, "", map[string]any{"username": "kid", "password": newAccountPassword}, local).wantError(t, 501, "NOT_IMPLEMENTED")
	}
}
