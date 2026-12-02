package daemon

import (
	"context"
	"maps"
	"strings"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/events"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// devicesWatchInterval is how often the device table is read.
const devicesWatchInterval = time.Second

// pendingSeparator joins the ids of the waiting pairing requests into one comparable string.
const pendingSeparator = ","

// deviceSource is the device table reader the watcher uses.
type deviceSource interface {
	Devices() ([]store.Device, error)
	ListPendingPairRequests(now int64) ([]store.PairRequest, error)
}

// deviceState is one reading of the device table and the waiting pairing requests,
// with the columns a device rewrites on every request blanked.
type deviceState struct {
	devices map[string]store.Device
	pending string
}

// devicesWatcher publishes a "devices" event when the device table or the waiting pairing requests change.
// It also drops the unfinished uploads of devices that were revoked or removed.
type devicesWatcher struct {
	src  deviceSource
	hub  *events.Hub
	drop func(deviceID string)
	logf func(string, ...any)
}

// read takes one reading of the source.
func (w *devicesWatcher) read() (deviceState, error) {
	list, err := w.src.Devices()
	if err != nil {
		return deviceState{}, err
	}
	reqs, err := w.src.ListPendingPairRequests(time.Now().Unix())
	if err != nil {
		return deviceState{}, err
	}
	s := deviceState{devices: make(map[string]store.Device, len(list))}
	for _, d := range list {
		d.LastSeen, d.LastAddress, d.LastVersion = 0, "", ""
		s.devices[d.ID] = d
	}
	ids := make([]string, 0, len(reqs))
	for _, r := range reqs {
		ids = append(ids, r.ID)
	}
	s.pending = strings.Join(ids, pendingSeparator)
	return s, nil
}

// run reads on every tick until ctx ends. The first reading sets the baseline; a failed one is logged and keeps it.
// On a change it drops the uploads of devices that are gone or newly revoked, then publishes.
func (w *devicesWatcher) run(ctx context.Context, tick <-chan time.Time) {
	var last deviceState
	known := false
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick:
		}
		cur, err := w.read()
		if err != nil {
			if ctx.Err() == nil {
				w.logf("devices: watch: %v", err)
			}
			continue
		}
		if known && (cur.pending != last.pending || !maps.Equal(cur.devices, last.devices)) {
			for id, before := range last.devices {
				if now, ok := cur.devices[id]; !ok || (now.Revoked && !before.Revoked) {
					w.drop(id)
				}
			}
			w.hub.Publish(events.KindDevices)
		}
		last, known = cur, true
	}
}

// startDevicesWatcher runs the watcher on a real ticker and returns its stop function.
func startDevicesWatcher(src deviceSource, hub *events.Hub, drop func(deviceID string), logf func(string, ...any)) (stop func()) {
	ctx, cancel := context.WithCancel(context.Background())
	t := time.NewTicker(devicesWatchInterval)
	done := make(chan struct{})
	w := &devicesWatcher{src: src, hub: hub, drop: drop, logf: logf}
	go func() {
		defer close(done)
		defer t.Stop()
		w.run(ctx, t.C)
	}()
	return func() { cancel(); <-done }
}
