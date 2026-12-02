package api_test

import (
	"net/http"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
)

// auditCount returns how many audit rows carry the action.
func auditCount(t *testing.T, r *rig, action string) int {
	t.Helper()
	page, err := r.alog.List(500, 0)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, e := range page.Entries {
		if e.Action == action {
			n++
		}
	}
	return n
}

// TestClearPairLocksIsLocalOnlyAndAuditedOnce (SR-7, SR-9): DELETE /pair/locks is refused to an owner device over
// TCP (also from the computer's own address) with no audit row, and works for the local peer with exactly one.
func TestClearPairLocksIsLocalOnlyAndAuditedOnce(t *testing.T) {
	r := newRig(t, rigOptions{withAudit: true})
	admin, _ := r.registerAdmin(newPhone("admin-1", 1))

	r.do("DELETE", "/pair/locks", admin, nil).wantError(t, 403, "FORBIDDEN")
	r.do("DELETE", "/pair/locks", admin, map[string]any{"source": "192.0.2.7"}, fromThisComputer).wantError(t, 403, "FORBIDDEN")
	if n := auditCount(t, r, pairing.ActionPairLockCleared); n != 0 {
		t.Fatalf("refused calls left %d audit rows", n)
	}
	res := r.do("DELETE", "/pair/locks", "", map[string]any{"source": "192.0.2.7"}, asLocal(localUser))
	if res.Code != http.StatusOK {
		t.Fatalf("local clear = %d %s", res.Code, res.Body.String())
	}
	if n := auditCount(t, r, pairing.ActionPairLockCleared); n != 1 {
		t.Fatalf("local clear left %d audit rows, want 1", n)
	}
}

// TestApproveByTypedCodeIsLocalOnlyAndAuditedOnce: POST /pair/requests/approve-code is refused to an owner device
// over TCP, and for the local peer a right code approves the waiting request with one approval audit row.
func TestApproveByTypedCodeIsLocalOnlyAndAuditedOnce(t *testing.T) {
	r := newRig(t, rigOptions{withAudit: true})
	admin, _ := r.registerAdmin(newPhone("admin-1", 1))
	p := newPhone("phone-1", 2)
	nonce, sig := r.proof(p)
	var created struct {
		RequestID string `json:"requestId"`
	}
	r.do("POST", "/pairing/generate", "", nil, asLocal(localUser))
	res := r.do("POST", "/pair/request", "", map[string]any{
		"deviceLabel": "tablet", "deviceId": p.id, "devicePublicKey": p.pub, "nonce": nonce, "signature": sig,
		"clientNonceCommit": commitOf(t, clientNonce),
	})
	res.json(t, &created)
	if res.Code != 200 || created.RequestID == "" {
		t.Fatalf("create = %d %s", res.Code, res.Body.String())
	}
	if res := r.do("POST", "/pair/request/"+created.RequestID+"/reveal", "", map[string]any{"clientNonce": clientNonce}); res.Code != 200 || len(r.prompts) != 1 {
		t.Fatalf("reveal = %d %s (prompts %d)", res.Code, res.Body.String(), len(r.prompts))
	}
	code := r.prompts[0].SAS

	body := map[string]any{"code": code}
	r.do("POST", "/pair/requests/approve-code", admin, body).wantError(t, 403, "FORBIDDEN")
	r.do("POST", "/pair/requests/approve-code", admin, body, fromThisComputer).wantError(t, 403, "FORBIDDEN")
	if n := auditCount(t, r, audit.ActionPairRequestApproved); n != 0 {
		t.Fatalf("refused calls approved %d requests", n)
	}
	res = r.do("POST", "/pair/requests/approve-code", "", body, asLocal(localUser))
	if res.Code != http.StatusOK {
		t.Fatalf("local approve-code = %d %s", res.Code, res.Body.String())
	}
	var out struct {
		ID string `json:"id"`
	}
	res.json(t, &out)
	if out.ID != created.RequestID {
		t.Fatalf("approved %q, want %q", out.ID, created.RequestID)
	}
	if n := auditCount(t, r, audit.ActionPairRequestApproved); n != 1 {
		t.Fatalf("local approval left %d audit rows, want 1", n)
	}
}

// TestCloseQRIsLocalOnlyAndAuditedOnce: DELETE /pairing/qr is refused to an owner device over TCP and leaves the QR
// live; for the local peer it ends the live QR (204) with one audit row, and a second call is 204 with no new row.
func TestCloseQRIsLocalOnlyAndAuditedOnce(t *testing.T) {
	r := newRig(t, rigOptions{withAudit: true})
	admin, _ := r.registerAdmin(newPhone("admin-1", 1))
	var gen struct {
		PairingCode string `json:"pairingCode"`
	}
	res := r.do("POST", "/pairing/generate", "", nil, asLocal(localUser))
	res.json(t, &gen)
	if res.Code != http.StatusOK || gen.PairingCode == "" {
		t.Fatalf("generate = %d %s", res.Code, res.Body.String())
	}

	r.do("DELETE", "/pairing/qr", admin, nil).wantError(t, 403, "FORBIDDEN")
	r.do("DELETE", "/pairing/qr", admin, nil, fromThisComputer).wantError(t, 403, "FORBIDDEN")
	if !r.svc.CodeLive(gen.PairingCode) || auditCount(t, r, pairing.ActionQRClosed) != 0 {
		t.Fatal("a refused call touched the live QR")
	}
	if res := r.do("DELETE", "/pairing/qr", "", nil, asLocal(localUser)); res.Code != http.StatusNoContent {
		t.Fatalf("local close = %d %s", res.Code, res.Body.String())
	}
	if r.svc.CodeLive(gen.PairingCode) {
		t.Fatal("the QR is still live after the close")
	}
	if n := auditCount(t, r, pairing.ActionQRClosed); n != 1 {
		t.Fatalf("close left %d audit rows, want 1", n)
	}
	if res := r.do("DELETE", "/pairing/qr", "", nil, asLocal(localUser)); res.Code != http.StatusNoContent {
		t.Fatalf("second close = %d", res.Code)
	}
	if n := auditCount(t, r, pairing.ActionQRClosed); n != 1 {
		t.Fatalf("a second close added a row: %d", n)
	}
}
