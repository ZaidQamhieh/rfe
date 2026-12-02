package daemon

import (
	"context"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/events"
)

// appsWatchInterval is how often the running-app watcher looks at the host while
// at least one event stream is open.
const appsWatchInterval = 500 * time.Millisecond

// signatureSource digests the host's running app processes; *apps.Service
// satisfies it. The digest changes exactly when an app process starts, ends or
// is replaced.
type signatureSource interface {
	ProcessSignature(ctx context.Context) (string, error)
}

// appsWatcher announces an "apps" event when the running app processes change
// (an app was opened or closed on the PC, not only through this agent). It scans
// on each tick only while somebody listens, so an idle agent never reads /proc.
type appsWatcher struct {
	src  signatureSource
	hub  *events.Hub
	logf func(string, ...any)
}

// run scans on every value of tick until ctx ends. The first scan after a quiet
// period only records a baseline: a stream that just opened fetches the current
// state itself. A failed scan is logged and keeps the last baseline.
func (w *appsWatcher) run(ctx context.Context, tick <-chan time.Time) {
	var last string
	known := false
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick:
		}
		if w.hub.Count() == 0 {
			known = false // nobody listens: stop scanning, forget the baseline
			continue
		}
		sig, err := w.src.ProcessSignature(ctx)
		if err != nil {
			if ctx.Err() == nil {
				w.logf("apps: watch: %v", err)
			}
			continue
		}
		if known && sig != last {
			w.hub.Publish(events.KindApps)
		}
		last, known = sig, true
	}
}

// startAppsWatcher runs the watcher on a real ticker and returns its stop function.
func startAppsWatcher(src signatureSource, hub *events.Hub, logf func(string, ...any)) (stop func()) {
	ctx, cancel := context.WithCancel(context.Background())
	t := time.NewTicker(appsWatchInterval)
	done := make(chan struct{})
	w := &appsWatcher{src: src, hub: hub, logf: logf}
	go func() {
		defer close(done)
		defer t.Stop()
		w.run(ctx, t.C)
	}()
	return func() { cancel(); <-done }
}
