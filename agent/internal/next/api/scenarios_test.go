package api_test

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
)

// The scenario suite: each protocol/scenarios/*.json file is one scenario, run against the real handler stack
// (the HTTP handler). desktop/src-tauri/tests runs the same files over TCP and over the local socket.
// Ops are fixed in this file; the JSON gives their inputs and what the answer must be. Setup items: "file:<name>"
// writes a file under the root, "floor:<n>" raises the client floor (FR-12), "accounts:off" leaves both account
// options off (SR-16).

type scenario struct {
	ID          string   `json:"id"`
	Title       string   `json:"title"`
	Requirement string   `json:"requirement"`
	Setup       []string `json:"setup"`
	Steps       []step   `json:"steps"`
}

type step struct {
	Do        string      `json:"do"`
	Dialog    string      `json:"dialog"`
	Paths     []string    `json:"paths"`
	Permanent bool        `json:"permanent"`
	Local     bool        `json:"local"`
	Method    string      `json:"method"`
	Path      string      `json:"path"`
	As        string      `json:"as"`
	Body      any         `json:"body"`
	Code      string      `json:"code"`
	Repeat    int         `json:"repeat"`
	Expect    expectation `json:"expect"`
}

type expectation struct {
	Status  int          `json:"status"`
	Code    string       `json:"code"`
	Results []expectItem `json:"results"`
}

type expectItem struct {
	Path string `json:"path"`
	OK   bool   `json:"ok"`
	Code string `json:"code"`
}

type batchReply struct {
	Results []struct {
		Path  string `json:"path"`
		OK    bool   `json:"ok"`
		Error *struct {
			Code string `json:"code"`
		} `json:"error"`
	} `json:"results"`
}

func TestScenarios(t *testing.T) {
	files, err := filepath.Glob("../../../../protocol/scenarios/*.json")
	if err != nil {
		t.Fatal(err)
	}
	if len(files) == 0 {
		t.Fatal("no scenarios found under protocol/scenarios")
	}
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var sc scenario
		if err := json.Unmarshal(raw, &sc); err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		t.Run(sc.ID, func(t *testing.T) { runScenario(t, sc) })
	}
}

// rigFor reads a scenario's setup list: the rig options it needs and the files to write under the root.
func rigFor(t *testing.T, sc scenario) (rigOptions, []string) {
	t.Helper()
	var ro rigOptions
	var files []string
	for _, s := range sc.Setup {
		switch {
		case strings.HasPrefix(s, "file:"):
			files = append(files, strings.TrimPrefix(s, "file:"))
		case strings.HasPrefix(s, "floor:"):
			n, err := strconv.Atoi(strings.TrimPrefix(s, "floor:"))
			if err != nil || n < 1 {
				t.Fatalf("%s: bad setup %q", sc.ID, s)
			}
			ro.minClient = func() int { return n }
		case s == "accounts:off":
			ro.accountsOff = true
		default:
			t.Fatalf("%s: unknown setup %q", sc.ID, s)
		}
	}
	return ro, files
}

// openRig starts the stack a scenario needs: the fs-extra stack when it writes files or deletes, the plain handler
// stack otherwise. An accounts-off rig has no admin: registering one goes through /register, which SR-16 refuses.
func openRig(t *testing.T, sc scenario, ro rigOptions, files []string) *xRig {
	t.Helper()
	switch {
	case len(files) > 0 || hasDelete(sc):
		return newXRigOpts(t, nil, ro)
	case usesPath(sc, "/system/backups"):
		h := newHostRig(t, func(s *api.HostServices) { s.Snapshots, s.Backups = &fakeTaker{}, fakeStatus{} })
		return &xRig{rig: h.rig, root: t.TempDir(), admin: h.admin, adminID: h.devID}
	case usesPath(sc, "/apps/"):
		m := newMisc(t, nil)
		return &xRig{rig: m.rig, root: t.TempDir(), admin: m.admin}
	}
	r := newRig(t, ro)
	x := &xRig{rig: r, root: t.TempDir()}
	if !ro.accountsOff {
		x.admin, x.adminID = r.registerAdmin(newPhone("admin-1", 1))
	}
	return x
}

func usesPath(sc scenario, sub string) bool {
	for _, st := range sc.Steps {
		if strings.Contains(st.Path, sub) {
			return true
		}
	}
	return false
}

func hasDelete(sc scenario) bool {
	for _, st := range sc.Steps {
		if st.Do == "delete" {
			return true
		}
	}
	return false
}

func runScenario(t *testing.T, sc scenario) {
	ro, files := rigFor(t, sc)
	x := openRig(t, sc, ro, files)
	for _, name := range files {
		x.put(name, 0)
	}
	sub := func(s string) string { return strings.ReplaceAll(s, "{root}", x.root) }
	for i, st := range sc.Steps {
		switch st.Do {
		case "health":
			res := x.do("GET", "/health", "", nil, localOpts(st.Local)...)
			if res.Code != st.Expect.Status {
				t.Fatalf("step %d health = %d, want %d", i, res.Code, st.Expect.Status)
			}
			if st.Local {
				var h struct {
					Features []string `json:"features"`
				}
				res.json(t, &h)
				found := false
				for _, f := range h.Features {
					if f == "local-api" {
						found = true
					}
				}
				if !found {
					t.Fatalf("step %d: the local socket answer does not name local-api: %s", i, res.Body.String())
				}
			}
		case "pair_request":
			if st.Dialog == "open" {
				if res := x.do("POST", "/pairing/generate", "", nil, asLocal(localUser)); res.Code != http.StatusOK {
					t.Fatalf("step %d open dialog = %d %s", i, res.Code, res.Body.String())
				}
			}
			// Each request is its own device: the one-pending rule is per source, not per device (FR-18).
			p := newPhone("phone-"+strconv.Itoa(i+1), byte(i+2))
			nonce, sig := x.proof(p)
			body := map[string]any{
				"deviceLabel": "tablet", "deviceId": p.id, "devicePublicKey": p.pub, "nonce": nonce, "signature": sig,
				"clientNonceCommit": commitOf(t, clientNonce),
			}
			res := x.do("POST", "/pair/request", "", body, fromSource("198.51.100.20"))
			checkStatus(t, i, res, st.Expect)
		case "pair_wrong_code":
			// Wrong codes from one source, each with a valid device proof; the source is pinned so the lock counts them (FR-16).
			p := newPhone("phone-lock", byte(i+2))
			n := st.Repeat
			if n == 0 {
				n = 1
			}
			for k := 0; k < n; k++ {
				res := x.do("POST", "/pair", "", x.rig.pairBody(p, st.Code), fromSource("198.51.100.30"))
				checkStatus(t, i, res, st.Expect)
			}
		case "transfer_cross_device":
			// A session one device opened is not visible to another paired device: 404, as for an unknown id.
			xr := newXferRig(t, nil)
			ownerTok, _ := xr.uploader("phone-1", 2, false)
			strangerTok, _ := xr.uploader("phone-2", 3, false)
			s := xr.open(ownerTok, "own.bin", xferPayload(xferSize), false)
			checkStatus(t, i, xr.do("GET", "/transfers/"+s.ID, strangerTok, nil), st.Expect)
		case "delete":
			paths := make([]string, len(st.Paths))
			for j, p := range st.Paths {
				paths[j] = sub(p)
			}
			q := "/fs"
			if st.Permanent {
				q += "?permanent=true"
			}
			token := x.admin
			if st.Local {
				token = ""
			}
			res := x.do("DELETE", q, token, map[string]any{"paths": paths}, localOpts(st.Local)...)
			checkStatus(t, i, res, st.Expect)
			if len(st.Expect.Results) > 0 {
				var reply batchReply
				res.json(t, &reply)
				if len(reply.Results) != len(st.Expect.Results) {
					t.Fatalf("step %d: %d results, want %d: %s", i, len(reply.Results), len(st.Expect.Results), res.Body.String())
				}
				for j, want := range st.Expect.Results {
					got := reply.Results[j]
					code := ""
					if got.Error != nil {
						code = got.Error.Code
					}
					if got.Path != sub(want.Path) || got.OK != want.OK || code != want.Code {
						t.Fatalf("step %d item %d = {%s ok=%v code=%q}, want {%s ok=%v code=%q}", i, j, got.Path, got.OK, code, want.Path, want.OK, want.Code)
					}
				}
			}
		case "call":
			// One request on the route the JSON names. "as": "admin" sends the admin device's token over TCP; "{admin_id}"
			// in the path is the admin device's id; a local step goes over the local socket with no token.
			token := ""
			if st.As == "admin" && !st.Local {
				token = x.admin
			}
			path := strings.ReplaceAll(st.Path, "{admin_id}", x.adminID)
			res := x.do(st.Method, path, token, st.Body, localOpts(st.Local)...)
			checkStatus(t, i, res, st.Expect)
		default:
			t.Fatalf("step %d: unknown op %q", i, st.Do)
		}
	}
}

func checkStatus(t *testing.T, i int, res result, want expectation) {
	t.Helper()
	if want.Code != "" {
		res.wantError(t, want.Status, want.Code)
		return
	}
	if res.Code != want.Status {
		t.Fatalf("step %d status = %d, want %d: %s", i, res.Code, want.Status, res.Body.String())
	}
}

// localOpts sends a step as the local owner, the identity the local socket gives its caller (no token).
func localOpts(local bool) []opt {
	if local {
		return []opt{asLocal(localUser)}
	}
	return nil
}
