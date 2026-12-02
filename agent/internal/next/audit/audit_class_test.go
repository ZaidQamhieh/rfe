package audit

import (
	"errors"
	"testing"
	"time"
)

func actionCounts(t *testing.T, l *Log) map[string]int {
	t.Helper()
	p, err := l.List(MaxLimit, 0)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]int{}
	for _, e := range p.Entries {
		out[e.Action]++
	}
	return out
}

// TestAnonymousFloodLeavesOwnerAndDeviceRowsIntact (FR-20): pair_request_approved, device_revoked and user_added
// rows written first survive a flood of rows nobody signed in for, with a retention far below the flood.
func TestAnonymousFloodLeavesOwnerAndDeviceRowsIntact(t *testing.T) {
	const retention = 20
	l, clk, _, _ := newLog(t, retention)
	for _, ev := range []Event{
		{Action: ActionPairRequestApproved, Actor: "owner", Target: "req-1"},
		{Action: ActionDeviceRevoked, Actor: "owner", Target: "dev-1"},
		{Action: ActionUserAdded, Actor: "owner", Target: "second"},
		{Action: ActionPair, Actor: "Pixel", Target: "dev-2", Class: ClassDevice},
	} {
		if _, err := l.Record(ev); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 20*retention; i++ {
		clk.t = clk.t.Add(time.Minute) // a minute apart, so the warning throttle is not what limits this
		for _, a := range []string{ActionLoginFailed, ActionPairLocked, ActionPairCodeMismatch, ActionPairLockOverflow} {
			l.Try(Event{Action: a, Actor: "198.51.100.1", Class: ClassAnonymous})
		}
	}
	got := actionCounts(t, l)
	for _, a := range []string{ActionPairRequestApproved, ActionDeviceRevoked, ActionUserAdded, ActionPair} {
		if got[a] != 1 {
			t.Fatalf("%s rows after the flood = %d, want 1 (%v)", a, got[a], got)
		}
	}
	anon := got[ActionLoginFailed] + got[ActionPairLocked] + got[ActionPairCodeMismatch] + got[ActionPairLockOverflow]
	if anon != retention {
		t.Fatalf("anonymous rows = %d, want the retention %d (%v)", anon, retention, got)
	}
}

// TestWarningRowsAreWrittenOnceAMinute (FR-20): a warning action is written once, throttled for a minute, then
// written again; the throttle is per action and a failing write does not use the slot up.
func TestWarningRowsAreWrittenOnceAMinute(t *testing.T) {
	l, clk, db, _ := newLog(t, 0)
	ev := Event{Action: ActionPairLockOverflow, Actor: "198.51.100.1", Class: ClassAnonymous}
	if _, err := l.Record(ev); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100; i++ {
		clk.t = clk.t.Add(500 * time.Millisecond) // 50 s in all
		if _, err := l.Record(ev); !errors.Is(err, ErrWarningThrottled) {
			t.Fatalf("record %d inside the minute: %v, want ErrWarningThrottled", i, err)
		}
		l.Try(ev)
	}
	if n := actionCounts(t, l)[ActionPairLockOverflow]; n != 1 {
		t.Fatalf("%d warning rows inside a minute, want 1", n)
	}
	// Other actions are not throttled by it.
	for i := 0; i < 3; i++ {
		if _, err := l.Record(Event{Action: ActionPairLocked, Class: ClassAnonymous}); err != nil {
			t.Fatalf("a non-warning row was refused: %v", err)
		}
	}
	clk.t = clk.t.Add(10 * time.Second)
	if _, err := l.Record(ev); err != nil {
		t.Fatalf("a minute after the first: %v", err)
	}
	if n := actionCounts(t, l)[ActionPairLockOverflow]; n != 2 {
		t.Fatalf("%d warning rows after a minute, want 2", n)
	}
	// A failed write gives the slot back, so the next one is not throttled.
	clk.t = clk.t.Add(2 * time.Minute)
	db.Close()
	if _, err := l.Record(ev); err == nil || errors.Is(err, ErrWarningThrottled) {
		t.Fatalf("a write to a closed store = %v, want a store error", err)
	}
	if _, err := l.Record(ev); errors.Is(err, ErrWarningThrottled) {
		t.Fatal("a failed write used the warning slot")
	}
}
