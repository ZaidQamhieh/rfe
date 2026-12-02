package api_test

import (
	"net/http"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
)

const policyAppID = "app_" + "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

func fromThisComputer(r *http.Request) { r.RemoteAddr = "127.0.0.1:5000" }

func TestAppsPolicyOnlyTheLocalOwnerMayChangeIt(t *testing.T) {
	m := newMisc(t, nil)
	body := map[string]any{"restricted": true, "allowed": []string{policyAppID}}

	// An admin device reached over the network (a phone signed in as owner) is refused.
	m.do(http.MethodPut, "/apps/policy", m.admin, body).wantError(t, 403, "FORBIDDEN")
	// An ordinary device is refused by tier, even from this computer.
	m.do(http.MethodPut, "/apps/policy", m.dev, body, fromThisComputer).wantError(t, 403, "FORBIDDEN")
	// An admin device on TCP loopback is an ordinary remote caller (Q7 a).
	m.do(http.MethodPut, "/apps/policy", m.admin, body, fromThisComputer).wantError(t, 403, "FORBIDDEN")
	if got := m.set.Get(); len(got.AllowedApps) != 0 {
		t.Fatalf("a refused call changed the policy: %+v", got)
	}

	var p api.AppsPolicyJSON
	res := m.do(http.MethodPut, "/apps/policy", "", body, asLocal(localUser))
	res.json(t, &p)
	if res.Code != http.StatusOK || !p.Restricted || len(p.Allowed) != 1 || p.Allowed[0] != policyAppID {
		t.Fatalf("put = %d %+v", res.Code, p)
	}
	if !m.set.Get().AppsRestricted {
		t.Fatal("the policy was not stored")
	}
}

func TestAppsPolicyGetIsAdminOnlyAndNeverNull(t *testing.T) {
	m := newMisc(t, nil)
	m.get("/apps/policy", m.dev).wantError(t, 403, "FORBIDDEN")
	var p api.AppsPolicyJSON
	m.get("/apps/policy", m.admin).json(t, &p)
	if !p.Restricted || p.Allowed == nil || len(p.Allowed) != 0 {
		t.Fatalf("default = %+v", p)
	}
}

func TestAppsPolicyRejectsABadAppId(t *testing.T) {
	m := newMisc(t, nil)
	m.do(http.MethodPut, "/apps/policy", "", map[string]any{"allowed": []string{"../etc"}}, asLocal(localUser)).wantError(t, 400, "BAD_REQUEST")
	m.do(http.MethodPut, "/apps/policy", "", "{nope", asLocal(localUser)).wantError(t, 400, "BAD_REQUEST")
}
