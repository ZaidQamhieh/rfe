package api_test

import (
	"bytes"
	"encoding/base64"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/apps"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/settings"
)

// optRig is the stack with the real settings service, whose account options (FR-13) decide the SR-16 gate, and the
// real pairing service as the account-server role.
type optRig struct {
	*rig
	set   *settings.Service
	log   *audit.Log
	acc   *fakeAccounts
	admin string
}

// newOptRig builds the stack. The owner is registered while the gate is held open for setup; afterwards only the
// settings decide, so both options start off, as on a new install.
func newOptRig(t *testing.T) *optRig {
	t.Helper()
	r := newRig(t, rigOptions{withAudit: true})
	st, err := settings.Open(r.db, settings.Options{RootsExplicit: true, SeedRoots: []string{t.TempDir()}, AgentName: testName})
	if err != nil {
		t.Fatal(err)
	}
	log := r.alog // the pairing service writes its rows to the same log
	acc := &fakeAccounts{}
	var setup atomic.Bool
	setup.Store(true)
	h, err := api.New(api.Config{
		Pairing: panicPairing{r.svc}, Devices: r.db, System: stubSystem{}, Policy: st, Logger: r.logs,
		Apps: apps.New(apps.Config{Lister: fakeLister{}, Launcher: r.launcher}),
		Misc: api.MiscServices{Settings: st, Audit: log, AccountServer: r.svc},
		Host: api.HostServices{Accounts: acc, AccountOption: func() bool { return setup.Load() || st.Get().AccountsOn() }},
	})
	if err != nil {
		t.Fatal(err)
	}
	r.h = h
	o := &optRig{rig: r, set: st, log: log, acc: acc}
	o.admin, _ = r.registerAdmin(newPhone("admin-phone", 1))
	setup.Store(false)
	return o
}

// rows returns the audit rows of one action, newest first.
func (o *optRig) rows(action string) []audit.Entry {
	o.t.Helper()
	page, err := o.log.List(0, 0)
	if err != nil {
		o.t.Fatal(err)
	}
	var out []audit.Entry
	for _, e := range page.Entries {
		if e.Action == action {
			out = append(out, e)
		}
	}
	return out
}

// TestAccountOptionsAreOffByDefaultAndOnlyTheLocalOwnerSwitchesThem (FR-13): both options read false on a new
// install, a remote admin who sends either is refused as a whole and nothing changes, the local owner switches them
// and the change is one audit row under local:<uid>, and switching off revokes no device.
func TestAccountOptionsAreOffByDefaultAndOnlyTheLocalOwnerSwitchesThem(t *testing.T) {
	o := newOptRig(t)
	var view api.AgentSettingsJSON
	res := o.do(http.MethodGet, "/settings", o.admin, nil)
	res.json(t, &view)
	if view.AddCentral == nil || *view.AddCentral || view.HostCentral == nil || *view.HostCentral {
		t.Fatalf("new install: addCentral/hostCentral = %v/%v, want false/false", view.AddCentral, view.HostCentral)
	}

	for _, body := range []map[string]any{
		{"addCentral": true}, {"hostCentral": true}, {"readOnly": true, "addCentral": true},
	} {
		o.do(http.MethodPatch, "/settings", o.admin, body).wantError(t, 403, "FORBIDDEN")
	}
	if got := o.set.Get(); got.AddCentral || got.HostCentral || got.ReadOnly {
		t.Fatalf("a refused call changed the settings: %+v", got)
	}
	if rows := o.rows(audit.ActionSettingsChanged); len(rows) != 0 {
		t.Fatalf("a refused call left a settings row: %+v", rows)
	}

	res = o.do(http.MethodPatch, "/settings", "", map[string]any{"addCentral": true}, asLocal(localUser))
	if res.Code != http.StatusOK || !o.set.Get().AddCentral || o.set.Get().HostCentral {
		t.Fatalf("local switch on = %d %s; settings %+v", res.Code, res.Body.String(), o.set.Get())
	}
	rows := o.rows(audit.ActionSettingsChanged)
	if len(rows) != 1 || rows[0].Actor != "local:"+localUser || !strings.Contains(rows[0].Detail, "addCentral=on") {
		t.Fatalf("audit rows = %+v", rows)
	}

	devicesBefore, err := o.db.Devices()
	if err != nil {
		t.Fatal(err)
	}
	res = o.do(http.MethodPatch, "/settings", "", map[string]any{"addCentral": false, "hostCentral": true}, asLocal(localUser))
	if res.Code != http.StatusOK || o.set.Get().AddCentral || !o.set.Get().HostCentral {
		t.Fatalf("local switch = %d %s; settings %+v", res.Code, res.Body.String(), o.set.Get())
	}
	res = o.do(http.MethodPatch, "/settings", "", map[string]any{"hostCentral": false}, asLocal(localUser))
	if res.Code != http.StatusOK || o.set.Get().AccountsOn() {
		t.Fatalf("local switch off = %d %s", res.Code, res.Body.String())
	}
	devicesAfter, err := o.db.Devices()
	if err != nil {
		t.Fatal(err)
	}
	if len(devicesAfter) != len(devicesBefore) {
		t.Fatalf("switching off changed the device list: %d -> %d", len(devicesBefore), len(devicesAfter))
	}
	for _, d := range devicesAfter {
		if d.Revoked {
			t.Fatalf("switching off revoked device %s", d.ID)
		}
	}
	if res := o.do(http.MethodGet, "/settings", o.admin, nil); res.Code != http.StatusOK {
		t.Fatalf("the admin session after switching off = %d %s", res.Code, res.Body.String())
	}
}

// TestAccountOptionsStayOffAfterAnUpgradeWithAccounts (FR-13): a database that already holds an account and no
// option rows (an upgrade) reads both options off, and a switch survives a reopen.
func TestAccountOptionsStayOffAfterAnUpgradeWithAccounts(t *testing.T) {
	o := newOptRig(t)
	users, err := o.db.Users()
	if err != nil || len(users) == 0 {
		t.Fatalf("the rig has no account: %v %v", users, err)
	}
	reopen := func() settings.Settings {
		t.Helper()
		st, err := settings.Open(o.db, settings.Options{RootsExplicit: true, SeedRoots: []string{t.TempDir()}, AgentName: testName})
		if err != nil {
			t.Fatal(err)
		}
		return st.Get()
	}
	if got := reopen(); got.AddCentral || got.HostCentral || got.AccountsOn() {
		t.Fatalf("after an upgrade: %+v", got)
	}
	o.do(http.MethodPatch, "/settings", "", map[string]any{"hostCentral": true}, asLocal(localUser))
	if got := reopen(); !got.HostCentral || got.AddCentral {
		t.Fatalf("after a switch and a reopen: %+v", got)
	}
}

// TestAccountGateRefusesTheNetworkRoutesWhileNoOptionIsOn (SR-16): login, register, the account key, the assertion
// and adduser over HTTPS are refused with 403 while both options are off; either option opens the gate; the local
// socket is never gated.
func TestAccountGateRefusesTheNetworkRoutesWhileNoOptionIsOn(t *testing.T) {
	o := newOptRig(t)
	gated := []struct{ method, path, token string }{
		{http.MethodPost, "/login", ""},
		{http.MethodPost, "/register", ""},
		{http.MethodGet, "/accounts/key", ""},
		{http.MethodPost, "/accounts/assertion", o.admin},
	}
	for _, g := range gated {
		o.do(g.method, g.path, g.token, map[string]any{}).wantError(t, 403, api.CodeAccountsOff)
	}
	if api.CodeAccountsOff != "ACCOUNTS_DISABLED" {
		t.Fatalf("the documented code is ACCOUNTS_DISABLED, got %q", api.CodeAccountsOff)
	}
	o.do(http.MethodPost, "/users", o.admin, addUserBody(testPassword)).wantError(t, 403, "FORBIDDEN")
	if o.acc.createdCount() != 0 {
		t.Fatalf("a gated adduser created an account: %v", o.acc.created)
	}

	// The local socket is not gated.
	if res := o.do(http.MethodPost, "/users", "", addUserBody(""), asLocal(localUser)); res.Code != http.StatusCreated {
		t.Fatalf("local adduser = %d %s", res.Code, res.Body.String())
	}
	if res := o.do(http.MethodGet, "/accounts/key", "", nil, asLocal(localUser)); strings.Contains(res.Body.String(), api.CodeAccountsOff) {
		t.Fatalf("the local socket was gated: %d %s", res.Code, res.Body.String())
	}

	for name, body := range map[string]map[string]any{"addCentral": {"addCentral": true}, "hostCentral": {"hostCentral": true}} {
		t.Run(name, func(t *testing.T) {
			o.do(http.MethodPatch, "/settings", "", body, asLocal(localUser))
			for _, g := range gated {
				res := o.do(g.method, g.path, g.token, map[string]any{})
				if strings.Contains(res.Body.String(), api.CodeAccountsOff) {
					t.Fatalf("%s %s still gated with %s on: %d %s", g.method, g.path, name, res.Code, res.Body.String())
				}
			}
			off := map[string]any{}
			for k := range body {
				off[k] = false
			}
			o.do(http.MethodPatch, "/settings", "", off, asLocal(localUser))
			o.do(http.MethodGet, "/accounts/key", "", nil).wantError(t, 403, api.CodeAccountsOff)
		})
	}
}

// TestAddUserOverHTTPSIsGatedByTheSettingsOption (FR-13): the real option switch, not a stub, lets an owner device
// add an account, and the refusal while it is off adds nothing.
func TestAddUserOverHTTPSIsGatedByTheSettingsOption(t *testing.T) {
	o := newOptRig(t)
	o.do(http.MethodPost, "/users", o.admin, addUserBody(testPassword)).wantError(t, 403, "FORBIDDEN")
	o.do(http.MethodPatch, "/settings", "", map[string]any{"addCentral": true}, asLocal(localUser))
	if res := o.do(http.MethodPost, "/users", o.admin, addUserBody(testPassword)); res.Code != http.StatusCreated {
		t.Fatalf("add with the option on = %d %s", res.Code, res.Body.String())
	}
	if o.acc.createdCount() != 1 {
		t.Fatalf("accounts = %v", o.acc.created)
	}
	if rows := o.rows(audit.ActionUserAdded); len(rows) != 1 || strings.Contains(rows[0].Detail+rows[0].Target, newAccountPassword) {
		t.Fatalf("audit rows = %+v", rows)
	}
}

// TestAccountServerRoleAndPinAreLocalOwnerOnly (S1, FR-4): a remote admin device cannot change or clear the
// account-server role or the pin (403 FORBIDDEN, nothing changes); the local owner can, and pins without a password.
func TestAccountServerRoleAndPinAreLocalOwnerOnly(t *testing.T) {
	o := newOptRig(t)
	get := func() api.AccountServerSettingsJSON {
		t.Helper()
		var v api.AccountServerSettingsJSON
		res := o.do(http.MethodGet, "/settings/account-server", o.admin, nil)
		if res.Code != http.StatusOK {
			t.Fatalf("get = %d %s", res.Code, res.Body.String())
		}
		res.json(t, &v)
		return v
	}
	pin := map[string]any{"trustedServer": map[string]any{
		"name": "Office", "publicKey": base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)),
	}}

	o.do(http.MethodPut, "/settings/account-server", o.admin, map[string]any{"enabled": true}).wantError(t, 403, "FORBIDDEN")
	o.do(http.MethodPut, "/settings/account-server", o.admin, map[string]any{"trustedServer": pin["trustedServer"], "password": testPassword}).wantError(t, 403, "FORBIDDEN")
	o.do(http.MethodDelete, "/settings/account-server", o.admin, nil).wantError(t, 403, "FORBIDDEN")
	if v := get(); v.Enabled || v.TrustedServer != nil {
		t.Fatalf("a refused remote call changed the role or the pin: %+v", v)
	}

	if res := o.do(http.MethodPut, "/settings/account-server", "", map[string]any{"enabled": true}, asLocal(localUser)); res.Code != http.StatusOK {
		t.Fatalf("local enable = %d %s", res.Code, res.Body.String())
	}
	if v := get(); !v.Enabled {
		t.Fatalf("the local enable did not stick: %+v", v)
	}
	// The local owner has no account: the pin needs no password.
	if res := o.do(http.MethodPut, "/settings/account-server", "", pin, asLocal(localUser)); res.Code != http.StatusOK {
		t.Fatalf("local pin = %d %s", res.Code, res.Body.String())
	}
	if v := get(); v.TrustedServer == nil || v.TrustedServer.Name != "Office" {
		t.Fatalf("the local pin did not stick: %+v", v)
	}
	rows := o.rows(audit.ActionAccountServerPinChanged)
	if len(rows) != 1 || rows[0].Actor != "local:"+localUser {
		t.Fatalf("pin audit rows = %+v", rows)
	}

	o.do(http.MethodDelete, "/settings/account-server", o.admin, nil).wantError(t, 403, "FORBIDDEN")
	if v := get(); v.TrustedServer == nil {
		t.Fatalf("a refused remote DELETE removed the pin")
	}
	if res := o.do(http.MethodDelete, "/settings/account-server", "", nil, asLocal(localUser)); res.Code != http.StatusNoContent {
		t.Fatalf("local unpin = %d %s", res.Code, res.Body.String())
	}
	if v := get(); v.TrustedServer != nil {
		t.Fatalf("the local unpin did not stick: %+v", v)
	}
}
