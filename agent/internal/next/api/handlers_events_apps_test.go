package api_test

import (
	"slices"
	"testing"

	evhub "github.com/ZaidQamhieh/rfe/agent/internal/events"
)

// The hub hands kinds over in its fixed order (files before settings before apps),
// so one publish of all three shows which of them a device is sent.
func TestAppsEventsReachOnlyDevicesThatMayViewApps(t *testing.T) {
	k := newKillRig(t, map[string]any{"viewApps": true})
	plain, _ := k.pairDevice(newPhone("p-noapps", 5)) // browse-only: no app grants
	ps, vs := openStream(t, k.rig, plain), openStream(t, k.rig, k.tok)
	ps.next(t)
	vs.next(t)
	k.hub.Publish(evhub.KindApps)
	k.hub.Publish(evhub.KindFiles)
	k.hub.Publish(evhub.KindSettings)
	// The stream may wake between two publishes, so only the set of kinds is fixed, not their order.
	got := []string{vs.next(t), vs.next(t), vs.next(t)}
	slices.Sort(got)
	want := []string{evhub.KindFiles, evhub.KindSettings, evhub.KindApps}
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("device with ViewApps got %q, want %q", got, want)
	}
	for _, want := range []string{evhub.KindFiles, evhub.KindSettings} {
		if got := ps.next(t); got != want {
			t.Fatalf("device without ViewApps got %q, want %q", got, want)
		}
	}
	k.hub.Publish(evhub.KindTransfers)
	if got := ps.next(t); got != evhub.KindTransfers {
		t.Fatalf("device without ViewApps got %q after the apps event, want transfers (apps must be skipped)", got)
	}
}
