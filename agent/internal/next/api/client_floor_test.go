package api_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
)

const clientAPIHeader = "X-RFE-Client-Api"

// FR-12: with a raised floor an authenticated request from a client below it, or one that says nothing, is refused
// with 426 CLIENT_TOO_OLD; with the compiled floor nothing is refused, so no client changes behaviour until a
// release raises the floor.
func TestClientBelowTheFloorIsRefusedAndOnlyThen(t *testing.T) {
	floor := 1
	r := newRig(t, rigOptions{minClient: func() int { return floor }})
	tok, _ := r.pairDevice(newPhone("floor-phone", 1))

	if res := r.do(http.MethodGet, "/status", tok, nil); res.Code != http.StatusOK {
		t.Fatalf("compiled floor, no header: %d %s", res.Code, res.Body.String())
	}
	floor = 3
	for _, c := range []struct {
		name   string
		header string
		ok     bool
	}{
		{"missing", "", false}, {"below", "2", false}, {"not a number", "abc", false}, {"zero", "0", false},
		{"negative", "-3", false}, {"overflow", "99999999999999999999", false},
		{"equal", "3", true}, {"above", "9", true},
	} {
		t.Run(c.name, func(t *testing.T) {
			var opts []opt
			if c.header != "" {
				opts = append(opts, withHeader(clientAPIHeader, c.header))
			}
			res := r.do(http.MethodGet, "/status", tok, nil, opts...)
			if c.ok {
				if res.Code != http.StatusOK {
					t.Fatalf("%q: %d %s", c.header, res.Code, res.Body.String())
				}
				return
			}
			res.wantError(t, http.StatusUpgradeRequired, api.CodeClientTooOld)
		})
	}
	// The message says which side updates.
	res := r.do(http.MethodGet, "/status", tok, nil, withHeader(clientAPIHeader, "2"))
	if e := res.errBody(t); !strings.Contains(e.Message, "update the app") {
		t.Fatalf("message %q does not name the app", e.Message)
	}
}

// The exemptions: health, the public routes, device revoke (also a device revoking itself) and the local socket.
func TestClientFloorExemptions(t *testing.T) {
	r := newRig(t, rigOptions{minClient: func() int { return 5 }})
	tok, id := r.pairDevice(newPhone("exempt-phone", 2))

	if res := r.do(http.MethodGet, "/health", tok, nil); res.Code != http.StatusOK {
		t.Fatalf("health with a token: %d", res.Code)
	}
	if res := r.do(http.MethodGet, "/health", "", nil); res.Code != http.StatusOK {
		t.Fatalf("health without a token: %d", res.Code)
	}
	if res := r.do(http.MethodPost, "/auth/challenge", "", nil); res.Code != http.StatusOK {
		t.Fatalf("a public route: %d", res.Code)
	}
	// A bad token is still 401: authentication comes before the floor.
	r.do(http.MethodGet, "/status", "not-a-token", nil).wantError(t, http.StatusUnauthorized, "UNAUTHORIZED")
	// The local socket sends no header and is never refused.
	if res := r.do(http.MethodGet, "/status", "", nil, asLocal(localUser)); res.Code == http.StatusUpgradeRequired {
		t.Fatalf("the local socket was refused: %s", res.Body.String())
	}
	// A device removes itself with no header: not refused for its version.
	if res := r.do(http.MethodDelete, "/devices/"+id, tok, nil); res.Code == http.StatusUpgradeRequired {
		t.Fatalf("self-revoke was refused: %s", res.Body.String())
	}
}
