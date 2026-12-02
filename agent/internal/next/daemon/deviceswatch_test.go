package daemon

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/events"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// fakeDevices is a scripted device table that can fail.
type fakeDevices struct {
	mu      sync.Mutex
	devices []store.Device
	pending []store.PairRequest
	err     error
}

func (f *fakeDevices) Devices() ([]store.Device, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.devices), f.err
}

func (f *fakeDevices) ListPendingPairRequests(int64) ([]store.PairRequest, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.pending), f.err
}

// set replaces the table (and the failure) under the lock.
func (f *fakeDevices) set(devices []store.Device, pending []store.PairRequest, err error) {
	f.mu.Lock()
	f.devices, f.pending, f.err = devices, pending, err
	f.mu.Unlock()
}

// devicesRig runs a devices watcher on a manual tick channel and records the dropped ids.
type devicesRig struct {
	src     *fakeDevices
	hub     *events.Hub
	sub     *events.Sub
	tick    chan time.Time
	mu      sync.Mutex
	dropped []string
}

// newDevicesRig starts a watcher over src; the subscriber is an admin one, as the devices event is admin-only.
func newDevicesRig(t *testing.T, src deviceSource) *devicesRig {
	t.Helper()
	r := &devicesRig{hub: events.NewHub(), tick: make(chan time.Time)}
	r.src, _ = src.(*fakeDevices)
	r.sub = r.hub.Subscribe(true)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	w := &devicesWatcher{src: src, hub: r.hub, logf: func(string, ...any) {}, drop: func(id string) {
		r.mu.Lock()
		r.dropped = append(r.dropped, id)
		r.mu.Unlock()
	}}
	go func() { defer close(done); w.run(ctx, r.tick) }()
	t.Cleanup(func() { cancel(); <-done; r.hub.Close() })
	return r
}

// step delivers one tick; sending the next one proves the first was handled.
func (r *devicesRig) step() {
	r.tick <- time.Time{}
	r.tick <- time.Time{}
}

// drops returns the ids dropped so far.
func (r *devicesRig) drops() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.dropped)
}

func TestDevicesWatcherPublishesOnlyOnARealChange(t *testing.T) {
	src := &fakeDevices{devices: []store.Device{{ID: "a", Label: "one", LastSeen: 1, LastAddress: "x", LastVersion: "1"}}}
	r := newDevicesRig(t, src)
	r.step() // baseline
	r.step() // unchanged
	if got := r.sub.Take(); len(got) != 0 {
		t.Fatalf("published %v without a change", got)
	}
	// A device that is only used (last seen, address, version) is not a change.
	src.set([]store.Device{{ID: "a", Label: "one", LastSeen: 99, LastAddress: "y", LastVersion: "2"}}, nil, nil)
	r.step()
	if got := r.sub.Take(); len(got) != 0 {
		t.Fatalf("ordinary use published %v", got)
	}
	// A changed grant is.
	src.set([]store.Device{{ID: "a", Label: "one", CanUpload: true}}, nil, nil)
	r.step()
	if got := r.sub.Take(); !slices.Equal(got, []string{events.KindDevices}) {
		t.Fatalf("a grant change published %v", got)
	}
	r.step()
	if got := r.sub.Take(); len(got) != 0 {
		t.Fatalf("the same state published again: %v", got)
	}
	if got := r.drops(); len(got) != 0 {
		t.Fatalf("dropped %v without a revoke", got)
	}
}

func TestDevicesWatcherDropsARevokedOrRemovedDevice(t *testing.T) {
	src := &fakeDevices{devices: []store.Device{{ID: "a"}, {ID: "b"}, {ID: "c"}}}
	r := newDevicesRig(t, src)
	r.step() // baseline
	src.set([]store.Device{{ID: "a", Revoked: true}, {ID: "c"}}, nil, nil)
	r.step()
	if got := r.sub.Take(); !slices.Equal(got, []string{events.KindDevices}) {
		t.Fatalf("published %v", got)
	}
	got := r.drops()
	slices.Sort(got)
	if !slices.Equal(got, []string{"a", "b"}) {
		t.Fatalf("dropped %v, want the revoked a and the removed b", got)
	}
	// Staying revoked is not a new revoke.
	src.set([]store.Device{{ID: "a", Revoked: true}, {ID: "c", ReadOnly: true}}, nil, nil)
	r.step()
	if got := r.drops(); len(got) != 2 {
		t.Fatalf("an already revoked device was dropped again: %v", got)
	}
}

func TestDevicesWatcherSeesWaitingPairRequests(t *testing.T) {
	src := &fakeDevices{}
	r := newDevicesRig(t, src)
	r.step() // baseline
	src.set(nil, []store.PairRequest{{ID: "r1"}}, nil)
	r.step()
	if got := r.sub.Take(); !slices.Equal(got, []string{events.KindDevices}) {
		t.Fatalf("a new request published %v", got)
	}
	src.set(nil, nil, nil)
	r.step()
	if got := r.sub.Take(); !slices.Equal(got, []string{events.KindDevices}) {
		t.Fatalf("an answered request published %v", got)
	}
}

func TestDevicesWatcherKeepsItsBaselineAcrossAFailedRead(t *testing.T) {
	src := &fakeDevices{devices: []store.Device{{ID: "a"}}}
	r := newDevicesRig(t, src)
	r.step() // baseline
	src.set(nil, nil, errors.New("database is locked"))
	r.step()
	src.set([]store.Device{{ID: "a"}}, nil, nil)
	r.step()
	if got := r.sub.Take(); len(got) != 0 {
		t.Fatalf("a failed read caused an event: %v", got)
	}
	if got := r.drops(); len(got) != 0 {
		t.Fatalf("a failed read dropped %v", got)
	}
}
