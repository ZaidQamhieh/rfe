package daemon

import (
	"context"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/events"
)

// settingsWatchInterval is how often the stored settings are re-read.
const settingsWatchInterval = time.Second

// settingsSource is the source of stored settings that the watcher refreshes.
type settingsSource interface {
	Refresh() (changed bool, err error)
}

// settingsWatcher adopts settings changed outside the daemon
// and publishes each change to the open event streams.
type settingsWatcher struct {
	src  settingsSource
	hub  *events.Hub
	logf func(string, ...any)
}

// tick refreshes once and publishes when something changed.
func (w *settingsWatcher) tick() {
	changed, err := w.src.Refresh()
	if err != nil {
		w.logf("settings watcher: %v", err)
		return
	}
	if changed {
		w.hub.Publish(events.KindSettings)
		w.hub.Publish(events.KindApps)
	}
}

// startSettingsWatcher runs the watcher until the returned stop is called.
func startSettingsWatcher(src settingsSource, hub *events.Hub, logf func(string, ...any)) (stop func()) {
	ctx, cancel := context.WithCancel(context.Background())
	t := time.NewTicker(settingsWatchInterval)
	done := make(chan struct{})
	w := &settingsWatcher{src: src, hub: hub, logf: logf}
	go func() {
		defer close(done)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				w.tick()
			}
		}
	}()
	return func() { cancel(); <-done }
}
