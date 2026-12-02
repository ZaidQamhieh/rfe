package daemon

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/events"
)

// fakeSig is a scripted signature source that counts its scans.
type fakeSig struct {
	mu    sync.Mutex
	sig   string
	err   error
	scans int
}

func (f *fakeSig) ProcessSignature(context.Context) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.scans++
	return f.sig, f.err
}

func (f *fakeSig) set(sig string, err error) {
	f.mu.Lock()
	f.sig, f.err = sig, err
	f.mu.Unlock()
}

func (f *fakeSig) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.scans
}

// watchRig runs a watcher on a manual tick channel. step sends one tick and waits
// until the watcher has handled it (the next tick is only accepted afterwards).
type watchRig struct {
	src  *fakeSig
	hub  *events.Hub
	tick chan time.Time
}

func newWatchRig(t *testing.T) *watchRig {
	t.Helper()
	r := &watchRig{src: &fakeSig{sig: "a"}, hub: events.NewHub(), tick: make(chan time.Time)}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	w := &appsWatcher{src: r.src, hub: r.hub, logf: func(string, ...any) {}}
	go func() { defer close(done); w.run(ctx, r.tick) }()
	t.Cleanup(func() { cancel(); <-done; r.hub.Close() })
	return r
}

// step delivers one tick; sending the next one proves the first was handled.
func (r *watchRig) step() {
	r.tick <- time.Time{}
	r.tick <- time.Time{}
}

func TestWatcherDoesNotScanWithoutListeners(t *testing.T) {
	r := newWatchRig(t)
	for i := 0; i < 3; i++ {
		r.step()
	}
	if n := r.src.count(); n != 0 {
		t.Fatalf("scanned %d times with no stream open", n)
	}
}

func TestWatcherPublishesOnlyWhenTheRunningSetChanges(t *testing.T) {
	r := newWatchRig(t)
	sub := r.hub.Subscribe(false)
	r.step() // baseline
	r.step() // unchanged
	if got := sub.Take(); len(got) != 0 {
		t.Fatalf("published %v without a change", got)
	}
	r.src.set("b", nil)
	r.step()
	if got := sub.Take(); len(got) != 1 || got[0] != events.KindApps {
		t.Fatalf("after a change published %v", got)
	}
	r.step()
	if got := sub.Take(); len(got) != 0 {
		t.Fatalf("same state published again: %v", got)
	}
}

func TestWatcherKeepsItsBaselineAcrossAFailedScanAndForgetsItWhenIdle(t *testing.T) {
	r := newWatchRig(t)
	sub := r.hub.Subscribe(false)
	r.step() // baseline "a"
	r.src.set("", errors.New("scan failed"))
	r.step()
	r.src.set("a", nil)
	r.step()
	if got := sub.Take(); len(got) != 0 {
		t.Fatalf("a failed scan caused an event: %v", got)
	}
	r.hub.Unsubscribe(sub)
	r.step() // idle: baseline dropped
	r.src.set("c", nil)
	sub = r.hub.Subscribe(false)
	r.step() // new baseline, no event
	if got := sub.Take(); len(got) != 0 {
		t.Fatalf("a new listener got a stale-baseline event: %v", got)
	}
}
