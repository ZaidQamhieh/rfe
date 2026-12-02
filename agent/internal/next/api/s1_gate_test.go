package api_test

import (
	"net/http"
	"testing"
)

// TestS1PairRequestRefusedWhileNoDialogIsOpen: with no pairing dialog or pair command open (no live QR), a pair request
// is refused PAIRING_CLOSED before its proof is checked, so it spends no nonce; once the owner opens the dialog it is taken.
func TestS1PairRequestRefusedWhileNoDialogIsOpen(t *testing.T) {
	r := newRig(t, rigOptions{})
	r.registerAdmin(newPhone("admin-1", 1))
	p := newPhone("phone-1", 2)
	nonce, sig := r.proof(p)
	body := map[string]any{
		"deviceLabel": "tablet", "deviceId": p.id, "devicePublicKey": p.pub, "nonce": nonce, "signature": sig,
		"clientNonceCommit": commitOf(t, clientNonce),
	}
	r.do("POST", "/pair/request", "", body).wantError(t, http.StatusConflict, "PAIRING_CLOSED")
	if res := r.do("POST", "/pairing/generate", "", nil, asLocal(localUser)); res.Code != http.StatusOK {
		t.Fatalf("generate = %d %s", res.Code, res.Body.String())
	}
	if res := r.do("POST", "/pair/request", "", body); res.Code != http.StatusOK {
		t.Fatalf("after the dialog opened, create = %d %s", res.Code, res.Body.String())
	}
}
