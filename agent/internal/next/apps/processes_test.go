package apps

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/authz"
)

const (
	refEditor = "/opt/apps/editor.desktop"
	refViewer = "/opt/apps/viewer.desktop"
)

// sigCall is one Signal the fake source received.
type sigCall struct {
	P     Process
	Force bool
}

// fakeProcs is a scripted ProcessSource that counts scans and records signals.
type fakeProcs struct {
	mu      sync.Mutex
	procs   []Process
	scanErr error
	sigErr  error
	scans   int
	calls   []sigCall
}

func (f *fakeProcs) Scan(context.Context) ([]Process, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.scans++
	return append([]Process(nil), f.procs...), f.scanErr
}

func (f *fakeProcs) Signal(_ context.Context, p Process, force bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, sigCall{p, force})
	return f.sigErr
}

func (f *fakeProcs) set(ps ...Process) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.procs = ps
}

func (f *fakeProcs) scanCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.scans
}

func (f *fakeProcs) signals() []sigCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]sigCall(nil), f.calls...)
}

// newProcRig is a rig whose two apps are launchable with distinct references.
func newProcRig(t *testing.T, mutate func(*Config), ps ...Process) (*rig, *fakeProcs) {
	t.Helper()
	fp := &fakeProcs{procs: ps}
	r := newRig(t, func(c *Config) {
		c.Processes = fp
		if mutate != nil {
			mutate(c)
		}
	})
	r.lister.apps = []Listing{
		{App: App{ID: idLaunchable, Name: "Editor", Launchable: true}, Ref: refEditor},
		{App: App{ID: idListedOnly, Name: "Viewer", Launchable: true}, Ref: refViewer},
	}
	return r, fp
}

var processIDShape = regexp.MustCompile("^proc_[0-9a-f]{32}$")

// listApp returns the catalog entry of app id for caller p.
func listApp(t *testing.T, r *rig, p authz.Principal, id string) App {
	t.Helper()
	cat, err := r.svc.List(context.Background(), p, anyPolicy)
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range cat.Apps {
		if a.ID == id {
			return a
		}
	}
	t.Fatalf("app %s not listed", id)
	return App{}
}

func TestListReportsRunningAndOpaqueProcessIDs(t *testing.T) {
	r, fp := newProcRig(t, nil,
		Process{PID: 4242, StartTime: 1000, Name: "editor", Tag: refEditor},
		Process{PID: 4243, StartTime: 1001, Name: "editor-helper", Tag: refEditor},
	)
	full := device("d", true, true)
	ed := listApp(t, r, full, idLaunchable)
	if !ed.Running || len(ed.Processes) != 2 {
		t.Fatalf("editor = %+v", ed)
	}
	for _, p := range ed.Processes {
		if !processIDShape.MatchString(p.ID) || strings.Contains(p.ID, "4242") {
			t.Fatalf("process id %q is not opaque", p.ID)
		}
	}
	if ed.Processes[0].ID == ed.Processes[1].ID {
		t.Fatal("two processes share an id")
	}
	if v := listApp(t, r, full, idListedOnly); v.Running || len(v.Processes) != 0 {
		t.Fatalf("viewer = %+v, want not running", v)
	}
	if fp.scanCount() != 2 {
		t.Fatalf("scans = %d, want one per List (2)", fp.scanCount())
	}
}

func TestListScansOncePerCallEvenWithManyApps(t *testing.T) {
	r, fp := newProcRig(t, nil, Process{PID: 1, StartTime: 1, Name: "a", Tag: refEditor})
	if _, err := r.svc.List(context.Background(), device("d", true, true), anyPolicy); err != nil {
		t.Fatal(err)
	}
	if fp.scanCount() != 1 {
		t.Fatalf("scans = %d, want 1", fp.scanCount())
	}
}

func TestViewOnlyCallerSeesRunningButNoProcesses(t *testing.T) {
	r, _ := newProcRig(t, nil, Process{PID: 4242, StartTime: 1000, Name: "editor", Tag: refEditor})
	ed := listApp(t, r, device("d", true, false), idLaunchable)
	if !ed.Running {
		t.Fatal("running must be visible to ViewApps")
	}
	if len(ed.Processes) != 0 {
		t.Fatalf("a view-only caller got processes: %+v", ed.Processes)
	}
}

func TestProcessIDsAreStableKeyedAndNeverMatchARecycledPID(t *testing.T) {
	r, fp := newProcRig(t, nil, Process{PID: 4242, StartTime: 1000, Name: "editor", Tag: refEditor})
	full := device("d", true, true)
	first := listApp(t, r, full, idLaunchable).Processes[0].ID
	if again := listApp(t, r, full, idLaunchable).Processes[0].ID; again != first {
		t.Fatalf("id changed between scans: %s vs %s", first, again)
	}
	fp.set(Process{PID: 4242, StartTime: 2000, Name: "editor", Tag: refEditor})
	if reused := listApp(t, r, full, idLaunchable).Processes[0].ID; reused == first {
		t.Fatal("a recycled PID (new start time) kept the old id")
	}
	err := r.svc.Kill(context.Background(), full, anyPolicy, idLaunchable, first, false)
	if e := asError(t, err); e.Code != CodeIconNotAvailable || e.Status != http.StatusNotFound {
		t.Fatalf("stale id: %v", err)
	}
	if len(fp.signals()) != 0 {
		t.Fatal("a stale process id reached the signal")
	}
	other := newProcRigNoList(t, Process{PID: 4242, StartTime: 1000, Name: "editor", Tag: refEditor})
	if id2 := listApp(t, other, full, idLaunchable).Processes[0].ID; id2 == first {
		t.Fatal("two services derive the same process id: the key is not per service")
	}
}

func newProcRigNoList(t *testing.T, ps ...Process) *rig {
	r, _ := newProcRig(t, nil, ps...)
	return r
}

func TestOnlyAnExactAbsoluteTagMatchesAnApp(t *testing.T) {
	r, _ := newProcRig(t, nil,
		Process{PID: 10, StartTime: 1, Name: "a", Tag: refEditor + ".bak"},
		Process{PID: 11, StartTime: 1, Name: "b", Tag: refEditor + "/x"},
		Process{PID: 12, StartTime: 1, Name: "c", Tag: "x" + refEditor},
		Process{PID: 13, StartTime: 1, Name: "d", Tag: "editor.desktop"},
		Process{PID: 14, StartTime: 1, Name: "e", Tag: ""},
	)
	if ed := listApp(t, r, device("d", true, true), idLaunchable); ed.Running {
		t.Fatalf("a near-miss tag matched: %+v", ed)
	}
}

func TestProcessNamesAreSanitizedAndCapped(t *testing.T) {
	r, _ := newProcRig(t, nil, Process{PID: 5, StartTime: 1, Name: "ed\x1b[31mit\n\x00or\u200b" + strings.Repeat("z", 200), Tag: refEditor})
	ed := listApp(t, r, device("d", true, true), idLaunchable)
	name := ed.Processes[0].Name
	for _, c := range name {
		if c < 0x20 || c == 0x7f || c == 0x200b {
			t.Fatalf("name %q holds a control or non-printable character", name)
		}
	}
	if len(name) == 0 || len(name) > maxProcessNameBytes {
		t.Fatalf("name %q has length %d", name, len(name))
	}
}

func TestProcessCountsAreCapped(t *testing.T) {
	var ps []Process
	for i := 0; i < MaxProcessesPerApp*3; i++ {
		ps = append(ps, Process{PID: 100 + i, StartTime: uint64(i + 1), Name: "w", Tag: refEditor})
	}
	r, _ := newProcRig(t, nil, ps...)
	if got := len(listApp(t, r, device("d", true, true), idLaunchable).Processes); got != MaxProcessesPerApp {
		t.Fatalf("processes per app = %d, want cap %d", got, MaxProcessesPerApp)
	}

	// Many apps: the total over all of them stops at MaxProcessesTotal.
	var lst []Listing
	ps = nil
	n := MaxProcessesTotal/MaxProcessesPerApp + 4
	for a := 0; a < n; a++ {
		ref := fmt.Sprintf("/opt/apps/a%d.desktop", a)
		lst = append(lst, Listing{App: App{ID: makeID(linuxIDDomain, ref), Name: fmt.Sprintf("App%02d", a), Launchable: true}, Ref: ref})
		for i := 0; i < MaxProcessesPerApp; i++ {
			ps = append(ps, Process{PID: 1000 + a*1000 + i, StartTime: 1, Name: "w", Tag: ref})
		}
	}
	r2, _ := newProcRig(t, nil, ps...)
	r2.lister.apps = lst
	cat, err := r2.svc.List(context.Background(), device("d", true, true), anyPolicy)
	if err != nil {
		t.Fatal(err)
	}
	total := 0
	for _, a := range cat.Apps {
		total += len(a.Processes)
	}
	if total != MaxProcessesTotal {
		t.Fatalf("total processes = %d, want cap %d", total, MaxProcessesTotal)
	}
}

func TestScanFailureStillListsTheCatalog(t *testing.T) {
	r, fp := newProcRig(t, nil, Process{PID: 1, StartTime: 1, Name: "a", Tag: refEditor})
	fp.scanErr = errors.New("proc unreadable")
	cat, err := r.svc.List(context.Background(), device("d", true, true), anyPolicy)
	if err != nil || len(cat.Apps) != 2 {
		t.Fatalf("catalog = %+v, err = %v", cat, err)
	}
	if cat.Apps[0].Running || cat.Apps[1].Running {
		t.Fatal("running reported although the scan failed")
	}
}

func TestKillSendsTermOrKillToTheScannedProcessOnly(t *testing.T) {
	proc := Process{PID: 4242, StartTime: 1000, Name: "editor", Tag: refEditor}
	r, fp := newProcRig(t, nil, proc)
	full := device("d", true, true)
	id := listApp(t, r, full, idLaunchable).Processes[0].ID
	if err := r.svc.Kill(context.Background(), full, anyPolicy, idLaunchable, id, false); err != nil {
		t.Fatal(err)
	}
	if err := r.svc.Kill(context.Background(), full, anyPolicy, idLaunchable, id, true); err != nil {
		t.Fatal(err)
	}
	got := fp.signals()
	if len(got) != 2 || got[0] != (sigCall{proc, false}) || got[1] != (sigCall{proc, true}) {
		t.Fatalf("signals = %+v", got)
	}
	ev := r.audit.all()
	if len(ev) != 2 || ev[0].Action != audit.ActionAppLaunch || ev[0].Target != idLaunchable ||
		!strings.Contains(ev[0].Detail, "outcome=kill_terminated") || !strings.Contains(ev[1].Detail, "outcome=kill_killed") {
		t.Fatalf("audit = %+v", ev)
	}
	for _, e := range ev {
		if strings.Contains(e.Detail, "4242") || strings.Contains(e.Detail, id) || strings.Contains(e.Detail, refEditor) {
			t.Fatalf("audit leaks a pid, process id or host path: %q", e.Detail)
		}
	}
}

func TestKillIsRefusedWithoutBothGrantsOrUnderReadOnly(t *testing.T) {
	proc := Process{PID: 4242, StartTime: 1000, Name: "editor", Tag: refEditor}
	r, fp := newProcRig(t, nil, proc)
	id := listApp(t, r, device("d", true, true), idLaunchable).Processes[0].ID
	ro := device("d", true, true)
	ro.ReadOnly = true
	cases := []struct {
		name string
		p    authz.Principal
		pol  authz.Policy
	}{
		{"view only", device("d", true, false), anyPolicy},
		{"launch only", device("d", false, true), anyPolicy},
		{"admin without grants", authz.Principal{DeviceID: "d", Admin: true}, anyPolicy},
		{"read-only device", ro, anyPolicy},
		{"global read-only", device("d", true, true), authz.Policy{ReadOnly: true}},
	}
	for _, c := range cases {
		err := r.svc.Kill(context.Background(), c.p, c.pol, idLaunchable, id, true)
		if err == nil {
			t.Errorf("%s: kill allowed", c.name)
		}
	}
	if len(fp.signals()) != 0 {
		t.Fatal("a refused caller reached the signal")
	}
	denied := 0
	for _, e := range r.audit.all() {
		if strings.Contains(e.Detail, "outcome=kill_denied") {
			denied++
		}
	}
	if denied != len(cases) {
		t.Fatalf("denied audit rows = %d, want %d", denied, len(cases))
	}
	err := r.svc.Kill(context.Background(), device("d", true, false), anyPolicy, idLaunchable, id, true)
	if e := asError(t, err); e.Code != CodeLaunchDenied || e.Status != http.StatusForbidden {
		t.Fatalf("view-only kill = %v", err)
	}
}

func TestKillRejectsMalformedIDsAndRawPIDs(t *testing.T) {
	r, fp := newProcRig(t, nil, Process{PID: 4242, StartTime: 1000, Name: "editor", Tag: refEditor})
	full := device("d", true, true)
	id := listApp(t, r, full, idLaunchable).Processes[0].ID
	if e := asError(t, r.svc.Kill(context.Background(), full, anyPolicy, "not-an-id", id, false)); e.Code != CodeBadAppID {
		t.Fatalf("code = %s", e.Code)
	}
	for _, bad := range []string{"", "4242", "proc_4242", "proc_" + strings.Repeat("g", 32), strings.ToUpper(id), id + "0", "../" + id} {
		if e := asError(t, r.svc.Kill(context.Background(), full, anyPolicy, idLaunchable, bad, false)); e.Code != CodeBadProcessID || e.Status != http.StatusBadRequest {
			t.Fatalf("process id %q: code = %s status = %d", bad, e.Code, e.Status)
		}
	}
	if len(fp.signals()) != 0 {
		t.Fatal("a malformed id reached the signal")
	}
}

func TestKillOfAnotherAppsProcessOrUnknownIDIsNotAvailable(t *testing.T) {
	r, fp := newProcRig(t, nil,
		Process{PID: 10, StartTime: 1, Name: "ed", Tag: refEditor},
		Process{PID: 11, StartTime: 1, Name: "vw", Tag: refViewer},
	)
	full := device("d", true, true)
	edID := listApp(t, r, full, idLaunchable).Processes[0].ID
	unknown := "proc_" + strings.Repeat("0", 32)
	for name, args := range map[string][2]string{
		"processId of app A under app B": {idListedOnly, edID},
		"unknown processId":              {idLaunchable, unknown},
		"unknown app":                    {makeID(linuxIDDomain, "nope.desktop"), edID},
	} {
		e := asError(t, r.svc.Kill(context.Background(), full, anyPolicy, args[0], args[1], true))
		if e.Code != "NOT_AVAILABLE" || e.Status != http.StatusNotFound {
			t.Errorf("%s: %s/%d", name, e.Code, e.Status)
		}
	}
	if len(fp.signals()) != 0 {
		t.Fatal("a process of another app was signalled")
	}
}

func TestKillMapsSourceFailures(t *testing.T) {
	r, fp := newProcRig(t, nil, Process{PID: 10, StartTime: 1, Name: "ed", Tag: refEditor})
	full := device("d", true, true)
	id := listApp(t, r, full, idLaunchable).Processes[0].ID
	fp.sigErr = ErrProcessGone
	if e := asError(t, r.svc.Kill(context.Background(), full, anyPolicy, idLaunchable, id, false)); e.Code != "NOT_AVAILABLE" || e.Status != 404 {
		t.Fatalf("gone: %s/%d", e.Code, e.Status)
	}
	fp.sigErr = errors.New("kill " + refEditor + ": operation not permitted")
	e := asError(t, r.svc.Kill(context.Background(), full, anyPolicy, idLaunchable, id, false))
	if e.Code != CodeKillFailed || e.Status != http.StatusBadGateway || strings.Contains(e.Message, "/opt") {
		t.Fatalf("failed: %+v", e)
	}
}

func TestKillHasItsOwnPerDeviceLimiter(t *testing.T) {
	r, _ := newProcRig(t, func(c *Config) { c.KillAttempts = 2 }, Process{PID: 10, StartTime: 1, Name: "ed", Tag: refEditor})
	a, b := device("a", true, true), device("b", true, true)
	id := listApp(t, r, a, idLaunchable).Processes[0].ID
	for i := 0; i < DefaultLaunchAttempts; i++ { // launches must not use the kill budget
		if err := r.svc.Launch(context.Background(), a, anyPolicy, idLaunchable); err != nil && !errors.Is(err, ErrLaunchRateLimited) {
			t.Fatal(err)
		}
	}
	for i := 0; i < 2; i++ {
		if err := r.svc.Kill(context.Background(), a, anyPolicy, idLaunchable, id, false); err != nil {
			t.Fatalf("kill %d: %v", i, err)
		}
	}
	e := asError(t, r.svc.Kill(context.Background(), a, anyPolicy, idLaunchable, id, false))
	if e.Code != CodeKillRateLimited || e.Status != http.StatusTooManyRequests {
		t.Fatalf("third kill = %+v", e)
	}
	if err := r.svc.Kill(context.Background(), b, anyPolicy, idLaunchable, id, false); err != nil {
		t.Fatalf("another device was limited: %v", err)
	}
	r.clock.advance(DefaultKillWindow + time.Second)
	if err := r.svc.Kill(context.Background(), a, anyPolicy, idLaunchable, id, false); err != nil {
		t.Fatalf("budget did not reset: %v", err)
	}
}

func TestProcessSignatureChangesOnlyWithTheRunningSet(t *testing.T) {
	p1 := Process{PID: 1, StartTime: 1, Name: "a", Tag: refEditor}
	p2 := Process{PID: 2, StartTime: 1, Name: "b", Tag: refViewer}
	r, fp := newProcRig(t, nil, p1, p2)
	sig := func() string {
		s, err := r.svc.ProcessSignature(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	base := sig()
	fp.set(p2, p1)
	if sig() != base {
		t.Fatal("signature depends on scan order")
	}
	fp.set(p1)
	if sig() == base {
		t.Fatal("an app exiting did not change the signature")
	}
	fp.set(p1, Process{PID: 2, StartTime: 9, Name: "b", Tag: refViewer})
	if sig() == base {
		t.Fatal("a recycled PID did not change the signature")
	}
	fp.scanErr = errors.New("boom")
	if _, err := r.svc.ProcessSignature(context.Background()); err == nil {
		t.Fatal("scan error not reported")
	}
}
