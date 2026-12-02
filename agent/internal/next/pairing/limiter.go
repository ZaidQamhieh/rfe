package pairing

import (
	"net"
	"net/netip"
	"strings"
	"sync"
	"time"
)

// unknownSource is the limiter key for a caller whose address is unusable.
const unknownSource = "unknown"

// ipv6PrefixBits is the number of leading IPv6 address bits that name one source:
// a /64.
const ipv6PrefixBits = 64

// limiter is a fixed-window counter per key, using an injected clock; when its
// table is full of live windows, a new key is refused.
type limiter struct {
	mu      sync.Mutex
	now     func() time.Time
	limit   int
	window  time.Duration
	maxKeys int
	m       map[string]*window
}

// window is one key's count since start.
type window struct {
	start time.Time
	n     int
}

// newLimiter allows limit hits per key per window.
func newLimiter(limit int, w time.Duration, maxKeys int, now func() time.Time) *limiter {
	return &limiter{now: now, limit: limit, window: w, maxKeys: maxKeys, m: make(map[string]*window)}
}

// Allow counts one hit for key and reports whether it is within the limit.
func (l *limiter) Allow(key string) bool {
	ok, _ := l.hit(key)
	return ok
}

// hit counts one hit for key and returns the start of the window it was counted in.
func (l *limiter) hit(key string) (ok bool, start time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	w := l.m[key]
	if w == nil || now.Sub(w.start) >= l.window {
		if w == nil && len(l.m) >= l.maxKeys {
			l.sweep(now)
			if len(l.m) >= l.maxKeys {
				return false, time.Time{}
			}
		}
		w = &window{start: now}
		l.m[key] = w
	}
	w.n++
	return w.n <= l.limit, w.start
}

// refund takes back one hit counted in the window that began at start; nothing
// happens when that window has ended.
func (l *limiter) refund(key string, start time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if w := l.m[key]; w != nil && w.start.Equal(start) && w.n > 0 {
		w.n--
	}
}

// Exhausted reports whether key has used up its allowance, without counting.
func (l *limiter) Exhausted(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.m[key]
	return w != nil && l.now().Sub(w.start) < l.window && w.n >= l.limit
}

// retryAfter is how long until key's current window ends and its allowance is
// back; zero when it has none running.
func (l *limiter) retryAfter(key string) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.m[key]
	if w == nil {
		return 0
	}
	return max(0, w.start.Add(l.window).Sub(l.now()))
}

// sweep drops windows that have ended; l.mu must be held.
func (l *limiter) sweep(now time.Time) {
	for k, w := range l.m {
		if now.Sub(w.start) >= l.window {
			delete(l.m, k)
		}
	}
}

// sourceKey names the source of a request for rate limiting: the IPv4 address,
// or the /64 of an IPv6 one. A port is ignored. The local owner's "local:<uid>"
// (never a network address) is its own key, not the shared unknown one.
func sourceKey(remote string) string {
	if strings.HasPrefix(remote, localActorPrefix) && len(remote) <= 64 {
		return remote
	}
	host := remote
	if h, _, err := net.SplitHostPort(remote); err == nil {
		host = h
	}
	a, err := netip.ParseAddr(host)
	if err != nil {
		return unknownSource
	}
	a = a.Unmap().WithZone("")
	if a.Is6() {
		p, err := a.Prefix(ipv6PrefixBits)
		if err != nil {
			return unknownSource
		}
		return p.String()
	}
	return a.String()
}

// dualLimiter applies a per-source limit and a shared limit over all sources.
type dualLimiter struct {
	perSource *limiter
	global    *limiter
}

// newDualLimiter allows attempts per source per window and attempts*factor in
// total.
func newDualLimiter(attempts int, w time.Duration, factor, maxKeys int, now func() time.Time) *dualLimiter {
	return &dualLimiter{
		perSource: newLimiter(attempts, w, maxKeys, now),
		global:    newLimiter(attempts*factor, w, 1, now),
	}
}

// Allow counts one attempt from remote against both limits, checking the source
// first.
func (d *dualLimiter) Allow(remote string) bool {
	return d.perSource.Allow(sourceKey(remote)) && d.global.Allow("")
}
