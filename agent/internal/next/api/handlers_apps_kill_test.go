package api_test

import (
	"net/http"
	"strings"
	"testing"

	evhub "github.com/ZaidQamhieh/rfe/agent/internal/events"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/apps"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/authz"
)

// killRig is a rig with an admin, a hub, one running Editor process and a
// paired device whose app grants the test sets.
type killRig struct {
	*rig
	hub        *evhub.Hub
	admin, tok string
	devID      string
}

func newKillRig(t *testing.T, grants map[string]any) *killRig {
	t.Helper()
	hub := evhub.NewHub()
	t.Cleanup(hub.Close)
	r := newRig(t, rigOptions{events: hub})
	k := &killRig{rig: r, hub: hub}
	k.admin, _ = r.registerAdmin(newPhone("admin-1", 1))
	k.tok, k.devID = r.pairDevice(newPhone("phone-1", 2))
	if grants != nil {
		if res := r.do("PATCH", "/devices/"+k.devID, k.admin, grants); res.Code != http.StatusOK {
			t.Fatalf("patch = %d %s", res.Code, res.Body.String())
		}
	}
	r.procs.set(apps.Process{PID: 4242, StartTime: 77, Name: "editor", Tag: editorRef})
	return k
}

var both = map[string]any{"viewApps": true, "launchApps": true}

// editor returns the Editor entry of GET /apps and the raw body.
func (k *killRig) editor(t *testing.T) (apps.App, string) {
	t.Helper()
	res := k.do("GET", "/apps", k.tok, nil)
	var cat apps.Catalog
	res.json(t, &cat)
	if res.Code != http.StatusOK {
		t.Fatalf("GET /apps = %d %s", res.Code, res.Body.String())
	}
	for _, a := range cat.Apps {
		if a.ID == appID {
			return a, res.Body.String()
		}
	}
	t.Fatal("editor not listed")
	return apps.App{}, ""
}

func killPath(app, proc string) string { return "/apps/" + app + "/processes/" + proc + "/kill" }

func TestAppsListShowsProcessesOnlyToDevicesThatMayLaunch(t *testing.T) {
	k := newKillRig(t, both)
	ed, body := k.editor(t)
	if !ed.Running || len(ed.Processes) != 1 || ed.Processes[0].Name != "editor" || !strings.HasPrefix(ed.Processes[0].ID, "proc_") {
		t.Fatalf("editor = %+v", ed)
	}
	if strings.Contains(body, "4242") || strings.Contains(body, editorRef) {
		t.Fatalf("body leaks a pid or host path: %s", body)
	}

	view := newKillRig(t, map[string]any{"viewApps": true})
	ed, body = view.editor(t)
	if !ed.Running || strings.Contains(body, "processes") {
		t.Fatalf("view-only device: running=%v body=%s", ed.Running, body)
	}
}

func TestKillStopsTheProcessAndAnnouncesAnAppsEvent(t *testing.T) {
	k := newKillRig(t, both)
	sub := k.hub.Subscribe(false)
	id := func() string { ed, _ := k.editor(t); return ed.Processes[0].ID }()
	res := k.do("POST", killPath(appID, id), k.tok, nil)
	if res.Code != http.StatusAccepted || strings.TrimSpace(res.Body.String()) != `{"status":"terminating"}` {
		t.Fatalf("kill = %d %s", res.Code, res.Body.String())
	}
	res = k.do("POST", killPath(appID, id), k.tok, map[string]any{"force": true})
	if res.Code != http.StatusAccepted || strings.TrimSpace(res.Body.String()) != `{"status":"killed"}` {
		t.Fatalf("forced kill = %d %s", res.Code, res.Body.String())
	}
	got := k.procs.signals()
	if len(got) != 2 || got[0].Force || !got[1].Force || got[0].P.PID != 4242 {
		t.Fatalf("signals = %+v", got)
	}
	if kinds := sub.Take(); len(kinds) != 1 || kinds[0] != evhub.KindApps {
		t.Fatalf("events after kill = %v", kinds)
	}
	if k.do("POST", killPath(appID, id), k.tok, map[string]any{"force": "yes"}).Code != http.StatusBadRequest {
		t.Fatal("a malformed body was accepted")
	}
}

func TestKillAllStopsEveryListedProcessOfTheApp(t *testing.T) {
	k := newKillRig(t, both)
	k.procs.set(
		apps.Process{PID: 4242, StartTime: 77, Name: "editor", Tag: editorRef},
		apps.Process{PID: 4243, StartTime: 78, Name: "editor-helper", Tag: editorRef},
		apps.Process{PID: 4244, StartTime: 79, Name: "editor-gpu", Tag: editorRef},
	)
	k.editor(t) // the listing the phone saw
	sub := k.hub.Subscribe(false)
	res := k.do("POST", "/apps/"+appID+"/kill", k.tok, map[string]any{"force": true})
	if res.Code != http.StatusAccepted || strings.TrimSpace(res.Body.String()) != `{"status":"killed","count":3}` {
		t.Fatalf("kill all = %d %s", res.Code, res.Body.String())
	}
	got := k.procs.signals()
	if len(got) != 3 || !got[0].Force {
		t.Fatalf("signals = %+v", got)
	}
	if kinds := sub.Take(); len(kinds) != 1 || kinds[0] != evhub.KindApps {
		t.Fatalf("events after kill all = %v", kinds)
	}
	k.do("POST", "/apps/not-an-id/kill", k.tok, nil).wantError(t, http.StatusBadRequest, apps.CodeBadAppID)
}

func TestKillAllNeedsTheKillGrants(t *testing.T) {
	k := newKillRig(t, map[string]any{"viewApps": true})
	k.do("POST", "/apps/"+appID+"/kill", k.tok, nil).wantError(t, http.StatusForbidden, apps.CodeLaunchDenied)
}

func TestLaunchAnnouncesAnAppsEventAndAFailedKillDoesNot(t *testing.T) {
	k := newKillRig(t, both)
	sub := k.hub.Subscribe(false)
	k.do("POST", "/apps/"+appID+"/launch", k.tok, nil)
	if kinds := sub.Take(); len(kinds) != 1 || kinds[0] != evhub.KindApps {
		t.Fatalf("events after launch = %v", kinds)
	}
	k.do("POST", killPath(appID, "proc_"+strings.Repeat("0", 32)), k.tok, nil).wantError(t, http.StatusNotFound, "NOT_AVAILABLE")
	if kinds := sub.Take(); len(kinds) != 0 {
		t.Fatalf("a refused kill published %v", kinds)
	}
}

func TestKillErrors(t *testing.T) {
	k := newKillRig(t, both)
	ed, _ := k.editor(t)
	id := ed.Processes[0].ID
	k.do("POST", killPath("not-an-id", id), k.tok, nil).wantError(t, http.StatusBadRequest, apps.CodeBadAppID)
	for _, bad := range []string{"4242", "proc_zz", "proc_" + strings.Repeat("A", 32)} {
		k.do("POST", killPath(appID, bad), k.tok, nil).wantError(t, http.StatusBadRequest, apps.CodeBadProcessID)
	}
	// A process id of the editor presented under another app is not available.
	k.do("POST", killPath(viewOnlyAppID, id), k.tok, nil).wantError(t, http.StatusNotFound, "NOT_AVAILABLE")
	k.do("POST", killPath(goneAppID, id), k.tok, nil).wantError(t, http.StatusNotFound, "NOT_AVAILABLE")
	k.procs.sigErr = apps.ErrProcessGone
	k.do("POST", killPath(appID, id), k.tok, nil).wantError(t, http.StatusNotFound, "NOT_AVAILABLE")
	k.procs.sigErr = nil
	if n := len(k.procs.signals()); n != 1 {
		t.Fatalf("signals = %d, want only the one that reached the source", n)
	}
}

func TestKillIsRefusedToViewOnlyAndReadOnlyDevices(t *testing.T) {
	k := newKillRig(t, both)
	ed, _ := k.editor(t)
	id := ed.Processes[0].ID

	viewTok, viewID := k.pairDevice(newPhone("phone-2", 3))
	k.do("PATCH", "/devices/"+viewID, k.admin, map[string]any{"viewApps": true})
	k.do("POST", killPath(appID, id), viewTok, nil).wantError(t, http.StatusForbidden, authz.CodeCapabilityDenied)

	k.do("PATCH", "/devices/"+k.devID, k.admin, map[string]any{"readOnly": true})
	if res := k.do("POST", killPath(appID, id), k.tok, nil); res.Code != http.StatusForbidden {
		t.Fatalf("read-only device kill = %d %s", res.Code, res.Body.String())
	}
	k.do("PATCH", "/devices/"+k.devID, k.admin, map[string]any{"readOnly": false})
	k.set.setReadOnly(true)
	if res := k.do("POST", killPath(appID, id), k.tok, nil); res.Code != http.StatusForbidden {
		t.Fatalf("kill under global read-only = %d %s", res.Code, res.Body.String())
	}
	if n := len(k.procs.signals()); n != 0 {
		t.Fatalf("a refused caller reached the signal (%d)", n)
	}
}

func TestKillRouteDecidesItsOwnAuthorizationSoRefusalsAreAudited(t *testing.T) {
	for _, r := range api.Routes {
		if r.Method == http.MethodPost && r.Pattern == "/apps/{id}/processes/{processId}/kill" {
			if !r.HandlerDecides() || r.Action != authz.ActionKillApps || r.Tier != api.TierDevice {
				t.Fatalf("route = %+v", r)
			}
			return
		}
	}
	t.Fatal("kill route missing")
}
