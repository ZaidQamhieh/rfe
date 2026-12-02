package api_test

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	evhub "github.com/ZaidQamhieh/rfe/agent/internal/events"
	"github.com/ZaidQamhieh/rfe/agent/internal/localapi"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/hostops"
)

const localUser = "1000"

// asLocal makes the request look as if it arrived on the local socket from the given user, which is what the
// socket's connection hook does after the peer check passed.
func asLocal(user string) opt {
	return func(r *http.Request) {
		*r = *r.WithContext(localapi.WithPeer(r.Context(), localapi.Peer{User: user}))
	}
}

// TestLocalOwnerChangesTheAppsPolicyAndTCPLoopbackCannot: PUT /apps/policy needs the local-owner principal. An
// admin device on 127.0.0.1 is an ordinary remote caller and is refused (replaces the old loopback-address rule),
// and on the socket no token is needed and a token that is sent confers nothing.
func TestLocalOwnerChangesTheAppsPolicyAndTCPLoopbackCannot(t *testing.T) {
	m := newMisc(t, nil)
	body := map[string]any{"restricted": true, "allowed": []string{policyAppID}}

	m.do(http.MethodPut, "/apps/policy", m.admin, body, fromThisComputer).wantError(t, 403, "FORBIDDEN")
	m.do(http.MethodPut, "/apps/policy", "", body, fromThisComputer).wantError(t, 401, "UNAUTHORIZED")
	if got := m.set.Get(); len(got.AllowedApps) != 0 {
		t.Fatalf("a refused call changed the policy: %+v", got)
	}

	res := m.do(http.MethodPut, "/apps/policy", "", body, asLocal(localUser))
	if res.Code != http.StatusOK || len(m.set.Get().AllowedApps) != 1 {
		t.Fatalf("local put = %d %s", res.Code, res.Body.String())
	}
	// A device token on the socket is ignored: a plain device token does not turn the call into a device call.
	res = m.do(http.MethodPut, "/apps/policy", m.dev, map[string]any{"restricted": false}, asLocal(localUser))
	if res.Code != http.StatusOK {
		t.Fatalf("local put with a stray token = %d %s", res.Code, res.Body.String())
	}
}

// TestLocalAdminWritesAreAuditedOnceUnderTheLocalActor: each admin write on the socket leaves exactly one audit
// row, actor local:<uid>, and no row holds a value that could be a secret.
func TestLocalAdminWritesAreAuditedOnceUnderTheLocalActor(t *testing.T) {
	m := newMisc(t, nil)
	local := asLocal(localUser)
	m.do(http.MethodPut, "/apps/policy", "", map[string]any{"restricted": true, "allowed": []string{policyAppID}}, local)
	m.do(http.MethodPatch, "/settings", "", map[string]any{"agentName": "Desk-secret-name"}, local)
	m.do(http.MethodPut, "/settings/bandwidth", "", map[string]any{"maxUploadBytesPerSec": 1000}, local)
	// A refused write leaves no row.
	m.do(http.MethodPut, "/apps/policy", "", map[string]any{"allowed": []string{"../etc"}}, local).wantError(t, 400, "BAD_REQUEST")

	page, err := m.log.List(100, 0)
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int{}
	for _, e := range page.Entries {
		if e.Action == audit.ActionLogin || e.Action == audit.ActionRegister || e.Action == audit.ActionPair {
			continue // the rig's own sign-ins
		}
		counts[e.Action]++
		if e.Actor != "local:"+localUser {
			t.Errorf("%s actor = %q, want local:%s", e.Action, e.Actor, localUser)
		}
		if e.Detail == "Desk-secret-name" || e.Detail == policyAppID {
			t.Errorf("%s detail holds a value: %q", e.Action, e.Detail)
		}
	}
	want := map[string]int{audit.ActionAppsPolicyChanged: 1, audit.ActionSettingsChanged: 2}
	if len(counts) != len(want) || counts[audit.ActionAppsPolicyChanged] != 1 || counts[audit.ActionSettingsChanged] != 2 {
		t.Fatalf("audit rows by action = %v, want %v", counts, want)
	}
}

// TestPairingApprovalAndMintAreLocalOnly (SR-7): approving, rejecting, listing and minting pairings is refused to
// every remote caller, even a signed-in owner device, and works for the local owner. A bad token is still 401.
func TestPairingApprovalAndMintAreLocalOnly(t *testing.T) {
	r := newRig(t, rigOptions{validateJail: func(root string) (string, error) { return root, nil }})
	admin, _ := r.registerAdmin(newPhone("admin-1", 1))
	routes := []struct{ method, path string }{
		{"POST", "/pairing/generate"},
		{"GET", "/pair/requests"},
		{"POST", "/pair/requests/nope/approve"},
		{"POST", "/pair/requests/nope/reject"},
	}
	for _, rt := range routes {
		r.do(rt.method, rt.path, admin, nil).wantError(t, 403, "FORBIDDEN")
		r.do(rt.method, rt.path, admin, nil, fromThisComputer).wantError(t, 403, "FORBIDDEN")
		r.do(rt.method, rt.path, "bad-token", nil).wantError(t, 401, "UNAUTHORIZED")
	}
	if res := r.do("POST", "/pairing/generate", "", nil, asLocal(localUser)); res.Code != http.StatusOK {
		t.Fatalf("local generate = %d %s", res.Code, res.Body.String())
	}
	if res := r.do("GET", "/pair/requests", "", nil, asLocal(localUser)); res.Code != http.StatusOK {
		t.Fatalf("local list = %d %s", res.Code, res.Body.String())
	}
	// Past the guard the id is simply unknown: not forbidden.
	if res := r.do("POST", "/pair/requests/nope/approve", "", nil, asLocal(localUser)); res.Code == http.StatusForbidden || res.Code == http.StatusUnauthorized {
		t.Fatalf("local approve was refused by the guard: %d %s", res.Code, res.Body.String())
	}
}

// TestSocketServesNoCredentialRoutesExceptHealth: pairing, register, login and the other public routes are not
// served on the local socket.
func TestSocketServesNoCredentialRoutesExceptHealth(t *testing.T) {
	r := newRig(t, rigOptions{})
	local := asLocal(localUser)
	for _, rt := range []struct{ method, path string }{
		{"POST", "/pair"}, {"POST", "/pair/request"}, {"GET", "/pair/request/x"}, {"POST", "/pair/request/x/reveal"},
		{"POST", "/auth/challenge"}, {"POST", "/register"}, {"POST", "/login"}, {"GET", "/share/x"}, {"POST", "/auth/logout"},
	} {
		r.do(rt.method, rt.path, "", map[string]any{}, local).wantError(t, 404, "NOT_FOUND")
	}
	if res := r.do("GET", "/health", "", nil, local); res.Code != http.StatusOK {
		t.Fatalf("local health = %d", res.Code)
	}
}

// TestHealthShowsLocalAPIOnlyToTheLocalPrincipal: version and features appear for the local owner without a
// token, with the local-api feature added; a paired device and an anonymous caller never see that feature.
func TestHealthShowsLocalAPIOnlyToTheLocalPrincipal(t *testing.T) {
	r := newRig(t, rigOptions{})
	tok, _ := r.registerAdmin(newPhone("admin-1", 1))
	type health struct {
		Status   string   `json:"status"`
		Version  string   `json:"version"`
		Features []string `json:"features"`
	}
	get := func(token string, o ...opt) health {
		var h health
		res := r.do("GET", "/health", token, nil, o...)
		res.json(t, &h)
		if res.Code != http.StatusOK {
			t.Fatalf("health = %d", res.Code)
		}
		return h
	}
	if h := get("", fromThisComputer); h.Version != "" || len(h.Features) != 0 {
		t.Fatalf("anonymous loopback caller sees detail: %+v", h)
	}
	if h := get(tok); h.Version == "" || slices.Contains(h.Features, "local-api") {
		t.Fatalf("paired admin health = %+v", h)
	}
	if h := get("", asLocal(localUser)); h.Version == "" || !slices.Contains(h.Features, "local-api") {
		t.Fatalf("local health = %+v, want version and local-api", h)
	}
	// A bearer token on the socket neither adds nor removes anything: the peer is what counts.
	if h := get(tok, asLocal(localUser)); !slices.Contains(h.Features, "local-api") {
		t.Fatalf("local health with a token = %+v", h)
	}
}

// openLocalStream opens GET /v1/events as the local owner: no token, the peer carried in the request context as the
// socket's connection hook does.
func openLocalStream(t *testing.T, r *rig) *sseStream {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		r.h.ServeHTTP(w, req.WithContext(localapi.WithPeer(req.Context(), localapi.Peer{User: localUser})))
	}))
	t.Cleanup(srv.Close)
	return streamFrom(t, srv, "")
}

// waitFor returns once the stream shows a line with the given prefix, or fails after 3 seconds.
func (s *sseStream) waitFor(t *testing.T, prefix string) {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		select {
		case l, ok := <-s.lines:
			if !ok {
				t.Fatalf("stream ended before %q", prefix)
			}
			if strings.HasPrefix(l, prefix) {
				return
			}
		case <-deadline:
			t.Fatalf("no %q within 3s", prefix)
		}
	}
}

// TestLocalOwnerEventStreamSurvivesTheHeartbeat (A): the local owner has no token to re-check, so the heartbeat keeps
// the stream open while the connection lives; a device stream still ends when the device is revoked.
func TestLocalOwnerEventStreamSurvivesTheHeartbeat(t *testing.T) {
	defer api.SetHeartbeatEvery(30 * time.Millisecond)()
	hub := evhub.NewHub()
	t.Cleanup(hub.Close)
	r := newRig(t, rigOptions{events: hub})
	admin, _ := r.registerAdmin(newPhone("admin-1", 1))
	tok, id := r.pairDevice(newPhone("p1", 2))

	local := openLocalStream(t, r)
	if k := local.next(t); k != evhub.KindHello {
		t.Fatalf("first event = %q", k)
	}
	dev := openStream(t, r, tok)
	dev.next(t)
	for i := 0; i < 3; i++ { // several heartbeats on each
		local.waitFor(t, ": ping")
		dev.waitFor(t, ": ping")
	}
	hub.Publish(evhub.KindFiles)
	if k := local.next(t); k != evhub.KindFiles {
		t.Fatalf("local stream event after the heartbeats = %q, want files", k)
	}

	if res := r.do("DELETE", "/devices/"+id, admin, nil); res.Code != http.StatusNoContent {
		t.Fatalf("revoke = %d", res.Code)
	}
	deadline := time.After(3 * time.Second)
	for open := true; open; {
		select {
		case _, ok := <-dev.lines:
			open = ok
		case <-deadline:
			t.Fatal("the revoked device's stream stayed open")
		}
	}
	hub.Publish(evhub.KindFiles) // the local stream is still alive (the revoke itself announced "devices" first)
	for k := local.next(t); k != evhub.KindFiles; k = local.next(t) {
		if k != evhub.KindDevices {
			t.Fatalf("local stream event = %q after the device was revoked", k)
		}
	}
}

// TestLocalPairingCallsAreAuditedUnderTheLocalActor (B, C): minting a code leaves one row naming local:<uid> and no
// code; a refused mint leaves none.
func TestLocalPairingCallsAreAuditedUnderTheLocalActor(t *testing.T) {
	r := newRig(t, rigOptions{withAudit: true, validateJail: func(root string) (string, error) { return root, nil }})
	local := asLocal(localUser)
	r.do("POST", "/pairing/generate", "", map[string]any{"guest": true}, local).wantError(t, 400, "BAD_REQUEST") // a guest code needs a folder
	res := r.do("POST", "/pairing/generate", "", map[string]any{"ttlSeconds": 60}, local)
	if res.Code != http.StatusOK {
		t.Fatalf("generate = %d %s", res.Code, res.Body.String())
	}
	var out struct {
		PairingCode string `json:"pairingCode"`
	}
	res.json(t, &out)
	page, err := r.alog.List(100, 0)
	if err != nil {
		t.Fatal(err)
	}
	var rows []audit.Entry
	for _, e := range page.Entries {
		if e.Action == audit.ActionPairingCodeMinted {
			rows = append(rows, e)
		}
	}
	if len(rows) != 1 || rows[0].Actor != "local:"+localUser || out.PairingCode == "" ||
		strings.Contains(rows[0].Actor+rows[0].Target+rows[0].Detail, out.PairingCode) {
		t.Fatalf("mint audit rows = %+v (code %q)", rows, out.PairingCode)
	}
}

// TestLocalOwnerHasItsOwnWakeBudget (E, D): the local owner's wake budget is its own, per user: it is not shared with
// an unknown key, another local user or a device; the row names local:<uid>.
func TestLocalOwnerHasItsOwnWakeBudget(t *testing.T) {
	sender := &fakeSender{}
	h := newHostRig(t, func(s *api.HostServices) {
		s.Wake = hostops.NewWaker(sender, hostops.WakerOptions{Budget: 1})
	})
	wake := func(token string, o opt) *httptest.ResponseRecorder {
		return h.do(http.MethodPost, "/wol", token, map[string]string{"mac": hostMAC}, o).ResponseRecorder
	}
	if res := wake("", asLocal("1000")); res.Code != http.StatusOK {
		t.Fatalf("first local wake = %d %s", res.Code, res.Body.String())
	}
	if res := wake("", asLocal("1000")); res.Code != http.StatusTooManyRequests {
		t.Fatalf("second local wake = %d, want 429", res.Code)
	}
	if res := wake("", asLocal("1001")); res.Code != http.StatusOK {
		t.Fatalf("another local user = %d, want its own budget", res.Code)
	}
	if res := wake(h.dev, func(*http.Request) {}); res.Code != http.StatusOK {
		t.Fatalf("a device = %d, want its own budget", res.Code)
	}
	byActor := map[string]int{}
	for _, e := range h.auditEntries() {
		if e.Action == audit.ActionWake {
			byActor[e.Actor]++
		}
	}
	if byActor["local:1000"] != 1 || byActor["local:1001"] != 1 || len(byActor) != 3 {
		t.Fatalf("wake audit rows by actor = %v, want one each for local:1000, local:1001 and the device", byActor)
	}
}
