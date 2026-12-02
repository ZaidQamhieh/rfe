package pairing

import (
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// seedRequest stores a committed request created at created (Unix seconds) from
// src, as a phone's request would be, without going through the service.
func (e *env) seedRequest(id, src string, created int64) {
	e.t.Helper()
	r := store.PairRequest{
		ID: id, Label: "tablet", ClientID: id, PublicKey: "k", NonceCommit: commitOf(fixedNonce),
		RemoteIP: src, Created: created, Expires: created + int64(PairRequestTTL/time.Second),
	}
	if err := e.db.CreatePairRequest(r, created, pairRequestLimits()); err != nil {
		e.t.Fatalf("seed %s: %v", id, err)
	}
}

// newRequestFrom runs the real CreateRequest for a fresh phone from src.
func (e *env) newRequestFrom(src string) (RequestCreated, error) {
	p := newPhone("late-"+src, 3)
	pr := e.proof(p)
	_, _ = e.svc.Generate(PC, GenerateRequest{}, nil)
	return e.svc.CreateRequest(RequestInput{Label: "late", DeviceID: p.id, PublicKey: p.pub, Nonce: pr.Nonce, Signature: pr.Signature, NonceCommit: commitOf(fixedNonce), RemoteIP: src})
}

// status is the stored status of request id.
func (e *env) status(id string) string {
	e.t.Helper()
	r, ok, err := e.db.GetPairRequest(id, e.clk.now().Unix())
	if err != nil || !ok {
		e.t.Fatalf("request %s: ok=%v err=%v", id, ok, err)
	}
	return r.Status
}

func TestFR18ASourceKeepsOneLiveRequest(t *testing.T) {
	e := newEnv(t)
	if _, err := e.newRequestFrom("198.51.100.9:1"); err != nil {
		t.Fatal(err)
	}
	_, err := e.newRequestFrom("198.51.100.9:2") // same source, another port
	wantCode(t, err, "PAIR_BUSY")
	if _, err := e.newRequestFrom("198.51.100.10:1"); err != nil {
		t.Fatalf("another source: %v", err)
	}
	// One /64 is one source.
	if _, err := e.newRequestFrom("[2001:db8:1:2::1]:1"); err != nil {
		t.Fatal(err)
	}
	_, err = e.newRequestFrom("[2001:db8:1:2:ffff::7]:1")
	wantCode(t, err, "PAIR_BUSY")
}

func TestFR18QueueHoldsSixtyFourAndRefusesWithA429WhenAllAreYoung(t *testing.T) {
	if PairQueueCap != 64 || PairQueueProtect != 60*time.Second {
		t.Fatalf("cap %d protect %v, want 64 and 60s", PairQueueCap, PairQueueProtect)
	}
	e := newEnv(t)
	for i := 0; i < PairQueueCap; i++ {
		e.seedRequest("req-"+itoa(i), "203.0.113."+itoa(i+1)+":1", t0.Unix()+int64(i%30))
	}
	e.clk.advance(30 * time.Second) // the oldest is 30 s old: all are inside the protected minute
	_, err := e.newRequestFrom("198.51.100.200:1")
	wantCode(t, err, "PAIR_BUSY")
	var pe *Error
	if !errors.As(err, &pe) || pe.Status != http.StatusTooManyRequests {
		t.Fatalf("error = %#v, want status 429", err)
	}
	for i := 0; i < PairQueueCap; i++ {
		if got := e.status("req-" + itoa(i)); got != store.PairCommitted {
			t.Fatalf("req-%d is %s, a young request was closed", i, got)
		}
	}
}

func TestFR18FullQueueEvictsTheOldestRequestOfTheBusiestSourceAfterSixtySeconds(t *testing.T) {
	e := newEnv(t)
	// req-0 is the oldest; req-5 and req-6 share the busiest source (two live requests).
	for i := 0; i < PairQueueCap; i++ {
		src := "203.0.113." + itoa(i+1) + ":1"
		if i == 5 || i == 6 {
			src = "203.0.113.250:1"
		}
		e.seedRequest("req-"+itoa(i), src, t0.Unix()+int64(i))
	}
	e.clk.advance(66 * time.Second) // req-0..req-6 are at least 60 s old, req-7 on are younger
	c, err := e.newRequestFrom("198.51.100.200:1")
	if err != nil {
		t.Fatalf("a full queue with old requests refused a new one: %v", err)
	}
	if got := e.status("req-5"); got != store.PairRejected {
		t.Fatalf("req-5 (oldest of the busiest source) is %s, want closed", got)
	}
	for _, id := range []string{"req-0", "req-6", "req-7", "req-63", c.RequestID} {
		if got := e.status(id); got != store.PairCommitted {
			t.Fatalf("%s is %s, want it left alone", id, got)
		}
	}
}

func TestFR18AFullQueueEvictsTheOldestWhenEverySourceHasOne(t *testing.T) {
	e := newEnv(t)
	for i := 0; i < PairQueueCap; i++ {
		e.seedRequest("req-"+itoa(i), "203.0.113."+itoa(i+1)+":1", t0.Unix()+int64(i%3))
	}
	e.clk.advance(63 * time.Second)
	if _, err := e.newRequestFrom("198.51.100.200:1"); err != nil {
		t.Fatal(err)
	}
	if got := e.status("req-0"); got != store.PairRejected {
		t.Fatalf("req-0 (oldest) is %s, want closed", got)
	}
	if got := e.status("req-1"); got != store.PairCommitted {
		t.Fatalf("req-1 is %s, want it left alone", got)
	}
}

// collidingIDs finds two request ids that show the same match code for fixedNonce.
func collidingIDs(t *testing.T) (string, string) {
	t.Helper()
	seen := map[string]string{}
	for i := 0; i < 2_000_000; i++ {
		id := "dup-" + itoa(i)
		sas, err := SAS(testFingerprint, fixedNonce, id)
		if err != nil {
			t.Fatal(err)
		}
		if other, ok := seen[sas]; ok {
			return other, id
		}
		seen[sas] = id
	}
	t.Fatal("no two request ids with one match code found")
	return "", ""
}

func TestFR18TwoWaitingRequestsWithTheSameMatchCodeRefuseApproval(t *testing.T) {
	e := newEnv(t)
	a, b := collidingIDs(t)
	for i, id := range []string{a, b} {
		e.seedRequest(id, "203.0.113."+itoa(i+1)+":1", t0.Unix())
		if _, err := e.db.RevealPairRequest(id, fixedNonce, t0.Unix(), 64); err != nil {
			t.Fatal(err)
		}
	}
	sas, _ := SAS(testFingerprint, fixedNonce, a)
	digits := strings.ReplaceAll(sas, " ", "")
	wantCode(t, e.svc.Decide(local, a, true), "CONFLICT")
	wantCode(t, e.svc.Decide(local, b, true), "CONFLICT")
	_, err := e.svc.ApproveTyped(local, "", digits)
	wantCode(t, err, "CONFLICT")
	_, err = e.svc.ApproveTyped(local, a, digits)
	wantCode(t, err, "CONFLICT")
	for _, id := range []string{a, b} {
		if got := e.status(id); got != store.PairPending {
			t.Fatalf("%s is %s after refused approvals, want pending", id, got)
		}
	}
	// Rejecting one resolves the clash.
	if err := e.svc.Decide(local, b, false); err != nil {
		t.Fatal(err)
	}
	if err := e.svc.Decide(local, a, true); err != nil {
		t.Fatalf("approving the remaining request: %v", err)
	}
}
