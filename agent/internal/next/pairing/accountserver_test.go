package pairing

import (
	"crypto/ed25519"
	"encoding/base64"
	"strings"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

func yes() *bool { b := true; return &b }

func TestAccountServerRoleKeyPinAndAssertion(t *testing.T) {
	e := newEnv(t)
	if err := e.db.CreateUser("owner", "hash:"+testPassword); err != nil {
		t.Fatal(err)
	}
	if err := e.db.CreateUser("spare", "hash:x"); err != nil { // the last account cannot be deleted
		t.Fatal(err)
	}
	ph := newPhone("dev-1", 7)
	c := Caller{DeviceID: "d1", Label: "Admin PC", Username: "owner", PublicKey: ph.pub, RemoteIP: srcA}

	if _, err := e.svc.AccountKey(); err == nil {
		t.Fatal("key served while the role is off")
	} else {
		wantCode(t, err, "ACCOUNT_SERVER_DISABLED")
	}
	_, _, err := e.svc.IssueAssertion(AssertionInput{Caller: c})
	wantCode(t, err, "ACCOUNT_SERVER_DISABLED")

	if _, err := e.svc.UpdateAccountServer(AccountServerUpdate{Enabled: yes(), Caller: c}); err != nil {
		t.Fatal(err)
	}
	k, err := e.svc.AccountKey()
	if err != nil || k.Name != "pc" || len(k.KeyFingerprint) != 64 {
		t.Fatalf("key %+v, %v", k, err)
	}

	aud := strings.Repeat("ab", 32)
	tok, exp, err := e.svc.IssueAssertion(AssertionInput{Audience: aud, DevicePublicKey: ph.pub, MemberNonce: "n1", Caller: c})
	if err != nil {
		t.Fatal(err)
	}
	pub, _ := base64.StdEncoding.DecodeString(k.PublicKey)
	claims, err := security.VerifyAssertionSignature(ed25519.PublicKey(pub), tok)
	if err != nil || claims.Sub != "owner" || claims.Aud != aud || claims.Exp != exp || claims.Nonce != "n1" {
		t.Fatalf("claims %+v, %v", claims, err)
	}
	// Only for the calling device's own key.
	other := newPhone("dev-2", 9)
	_, _, err = e.svc.IssueAssertion(AssertionInput{Audience: aud, DevicePublicKey: other.pub, MemberNonce: "n", Caller: c})
	wantCode(t, err, "FORBIDDEN")

	// Deleting the account raises the epoch and ends what it could still sign.
	if err := e.db.DeleteUser("owner"); err != nil {
		t.Fatal(err)
	}
	_, _, err = e.svc.IssueAssertion(AssertionInput{Audience: aud, DevicePublicKey: ph.pub, MemberNonce: "n", Caller: c})
	wantCode(t, err, "FORBIDDEN")

	// A pin needs the password; the refusals pin nothing.
	if err := e.db.CreateUser("owner", "hash:"+testPassword); err != nil {
		t.Fatal(err)
	}
	pin := &ServerPin{Name: "Office", PublicKey: base64.StdEncoding.EncodeToString(make([]byte, ed25519.PublicKeySize))}
	_, err = e.svc.UpdateAccountServer(AccountServerUpdate{Pin: pin, Caller: c})
	wantCode(t, err, "CAPABILITY_DENIED")
	e.clk.advance(AccountCheckGap) // one password check per account every gap (FR-20)
	_, err = e.svc.UpdateAccountServer(AccountServerUpdate{Pin: pin, Password: "nope", Caller: c})
	wantCode(t, err, "INVALID_CREDENTIALS")
	e.clk.advance(AccountCheckGap)
	got, err := e.svc.UpdateAccountServer(AccountServerUpdate{Pin: pin, Password: testPassword, Caller: c})
	if err != nil || got.Trusted == nil || got.Trusted.Name != "Office" {
		t.Fatalf("pin %+v, %v", got, err)
	}
	if err := e.svc.UntrustAccountServer(c); err != nil {
		t.Fatal(err)
	}
	if v, _ := e.svc.AccountServerSettings(); v.Trusted != nil {
		t.Fatalf("still pinned: %+v", v)
	}
	// Wrong passwords spend the account's budget, then even the right one is refused.
	var last error
	for i := 0; i < AccountFailures+2; i++ {
		e.clk.advance(AccountCheckGap)
		_, last = e.svc.UpdateAccountServer(AccountServerUpdate{Pin: pin, Password: "nope", Caller: c})
	}
	wantCode(t, last, "RATE_LIMITED")
	e.clk.advance(AccountCheckGap)
	_, err = e.svc.UpdateAccountServer(AccountServerUpdate{Pin: pin, Password: testPassword, Caller: c})
	wantCode(t, err, "RATE_LIMITED")
}
