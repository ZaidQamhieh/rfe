package pairing

import (
	"strings"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
)

// localOwner is the actor the API hands the pairing service for a call on the local socket.
var localOwner = Actor{Name: "local:1000", Admin: true}

// events returns a copy of the recorded audit events.
func (r *recorder) events() []audit.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]audit.Event(nil), r.ev...)
}

// TestDecideAndGenerateWriteOneAuditRowNamingTheActor (B): approving, rejecting and minting a code each leave one
// row whose actor is the caller; no row holds the code, the match code or a request secret; a refused call leaves none.
func TestDecideAndGenerateWriteOneAuditRowNamingTheActor(t *testing.T) {
	e := newEnv(t)
	approveID := e.startRequest(newPhone("client-1", 1), false)
	rejectID := e.startRequest(newPhone("client-2", 2), false)
	sas := e.prompts[0].SAS
	before := len(e.log.events())

	wantCode(t, e.svc.Decide(localOwner, "no-such-request", true), "NOT_FOUND")
	if err := e.svc.Decide(Actor{DeviceID: "x", Name: "x"}, approveID, true); err == nil {
		t.Fatal("a non-admin approved")
	}
	if got := len(e.log.events()); got != before {
		t.Fatalf("refused calls wrote %d audit rows", got-before)
	}

	if err := e.svc.Decide(localOwner, approveID, true); err != nil {
		t.Fatal(err)
	}
	if err := e.svc.Decide(localOwner, rejectID, false); err != nil {
		t.Fatal(err)
	}
	minted, err := e.svc.Generate(localOwner, GenerateRequest{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	rows := e.log.events()[before:]
	want := []struct{ action, target string }{
		{audit.ActionPairRequestApproved, approveID}, {audit.ActionPairRequestRejected, rejectID}, {audit.ActionPairingCodeMinted, ""},
	}
	if len(rows) != len(want) {
		t.Fatalf("audit rows = %+v, want %d", rows, len(want))
	}
	for i, w := range want {
		r := rows[i]
		if r.Action != w.action || r.Target != w.target || r.Actor != "local:1000" || !strings.Contains(r.Detail, "local:1000") {
			t.Errorf("row %d = %+v, want %s by local:1000", i, r, w.action)
		}
		for _, secret := range []string{minted.Code, sas, minted.QR.CertFingerprint} {
			if secret != "" && strings.Contains(r.Actor+r.Target+r.Detail, secret) {
				t.Errorf("row %d holds a secret: %+v", i, r)
			}
		}
	}
	// The device poll still writes its own "pair" row, after the decision.
	if _, err := e.svc.Poll(approveID, fixedNonce, srcA); err != nil {
		t.Fatal(err)
	}
	if got := e.log.actions(); !strings.HasSuffix(got, "pairing_code_minted,pair") {
		t.Fatalf("audit = %q", got)
	}
}

// TestSanitizeLabelRefusesTheLocalActorPrefix (C): a device cannot choose a name that starts like the local owner's
// audit actor, whatever the case, spacing or hidden control characters.
func TestSanitizeLabelRefusesTheLocalActorPrefix(t *testing.T) {
	for _, in := range []string{"local:1000", "LOCAL:1000", "Local:x", "  local:1", "lo\x00cal:1000", "\tLoCaL:"} {
		if got := sanitizeLabel(in); got != unnamedDeviceLabel {
			t.Errorf("sanitizeLabel(%q) = %q, want the unnamed label", in, got)
		}
	}
	for _, in := range []string{"locale:1", "my local:1", "local", "my phone"} {
		if got := sanitizeLabel(in); got != in {
			t.Errorf("sanitizeLabel(%q) = %q, want it kept", in, got)
		}
	}
}

// TestADeviceActorNeverPassesForTheLocalOwner (C): a device stored with a forged label shows as "device:<label>" in
// the audit trail; the local owner and the PC (no device id) keep their names.
func TestADeviceActorNeverPassesForTheLocalOwner(t *testing.T) {
	if got := (Actor{DeviceID: "d1", Name: "local:1000"}).AuditName(); got != "device:local:1000" {
		t.Errorf("forged device label shows as %q", got)
	}
	if got := (Actor{DeviceID: "d1", Name: "my phone"}).AuditName(); got != "my phone" {
		t.Errorf("device label shows as %q", got)
	}
	for _, a := range []Actor{localOwner, PC} {
		if got := a.AuditName(); got != a.Name {
			t.Errorf("%+v shows as %q", a, got)
		}
	}
	if got := (Caller{DeviceID: "d1", Label: "Local:1000"}).auditName(); got != "device:Local:1000" {
		t.Errorf("forged caller label shows as %q", got)
	}
}

// TestAccountServerCallsByTheLocalOwnerAreAuditedAndStillNeedAnAccount (D): the audit actor is local:<uid>, and a
// trusted-server pin change by the local owner stays refused (it has no account password).
func TestAccountServerCallsByTheLocalOwnerAreAuditedAndStillNeedAnAccount(t *testing.T) {
	e := newEnv(t)
	local := Caller{Label: "local:1000", RemoteIP: "local:1000"}
	if _, err := e.svc.UpdateAccountServer(AccountServerUpdate{Enabled: yes(), Caller: local}); err != nil {
		t.Fatal(err)
	}
	pin := &ServerPin{Name: "Office", PublicKey: strings.Repeat("A", 43) + "="}
	_, err := e.svc.UpdateAccountServer(AccountServerUpdate{Pin: pin, Password: "pw", Caller: local})
	wantCode(t, err, "CAPABILITY_DENIED")
	if _, err := e.db.SetTrustedAccountServer("Office", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="); err != nil {
		t.Fatal(err)
	}
	if err := e.svc.UntrustAccountServer(local); err != nil {
		t.Fatal(err)
	}
	var actors []string
	for _, ev := range e.log.events() {
		if ev.Action == audit.ActionAccountServer {
			actors = append(actors, ev.Actor)
		}
	}
	if len(actors) != 2 || actors[0] != "local:1000" || actors[1] != "local:1000" {
		t.Fatalf("account server audit actors = %v, want two local:1000", actors)
	}
}

// TestTheLocalOwnerHasItsOwnRateLimitKey (E): "local:<uid>" is a bucket of its own, not the shared unknown one, and a
// caller without a device keys by its source.
func TestTheLocalOwnerHasItsOwnRateLimitKey(t *testing.T) {
	if got := sourceKey("local:1000"); got != "local:1000" {
		t.Errorf("sourceKey(local:1000) = %q", got)
	}
	if sourceKey("local:1000") == sourceKey("local:1001") || sourceKey("local:1000") == unknownSource {
		t.Error("local owners share a bucket")
	}
	if got := sourceKey("not an address"); got != unknownSource {
		t.Errorf("sourceKey(junk) = %q", got)
	}
	if got := (Caller{DeviceID: "d1", RemoteIP: "10.0.0.1"}).rateKey(); got != "d1" {
		t.Errorf("device rateKey = %q", got)
	}
	if got := (Caller{RemoteIP: "local:1000"}).rateKey(); got != "local:1000" {
		t.Errorf("local rateKey = %q", got)
	}
}
