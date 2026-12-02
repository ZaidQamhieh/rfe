package pairing

import (
	"math"
	"net/netip"
	"sync"
	"time"
)

// Lockout rules for guessing a pairing code or QR secret (FR-16, SR-14). The
// unit is the source (an IPv4 address or an IPv6 /64). Five wrong guesses lock it;
// each later wrong guess after a lock ended locks it again for twice as long, up
// to a week.
const (
	LockoutAttempts    = 5                // wrong guesses that lock a source
	LockoutBase        = 30 * time.Minute // length of the first lock
	LockoutCap         = 168 * time.Hour  // longest lock (one week)
	MaxSourceEntries   = 100_000          // sources the lock table remembers
	overflowWarnPeriod = time.Minute      // at most one overflow warning row per period
	guessBudgetPerMin  = 40               // wrong guesses per minute over all sources
	counterIdleTTL     = LockoutBase      // a count with no lock is forgotten after this long
	historyIdleTTL     = LockoutCap       // lock history is forgotten after this long without a wrong guess
)

// lockEntry is what the table remembers of one source: its wrong guesses, how
// many locks it earned, until when it is locked and when it last did something.
type lockEntry struct {
	wrong   int
	locks   int
	until   time.Time
	touched time.Time
}

// lockEvent describes what one wrong guess did to the table, for writing audit rows.
type lockEvent struct {
	locked       bool          // this guess started a lock
	duration     time.Duration // its length
	wrong        int           // wrong guesses counted for the source
	overflowNew  bool          // the source was put in the shared bucket and a warning row is due
	overflowUsed bool          // the source shares the overflow bucket

	// What the failed guess changed, so it can be undone.
	counted     bool      // the guess raised the entry's wrong count
	lockUntil   time.Time // the lock it started (when locked)
	prevUntil   time.Time // the entry's lock end before it
	prevTouched time.Time // the entry's last-activity time before it
}

// lockTable is the bounded per-source lock state. It never evicts an active
// lock; sources that do not fit share one overflow bucket.
type lockTable struct {
	mu        sync.Mutex
	now       func() time.Time
	maxKeys   int
	m         map[string]*lockEntry
	overflow  lockEntry
	nextSweep time.Time // no entry can be evicted before this time
	lastWarn  time.Time
}

// newLockTable makes an empty table holding at most maxKeys sources.
func newLockTable(maxKeys int, now func() time.Time) *lockTable {
	return &lockTable{now: now, maxKeys: maxKeys, m: make(map[string]*lockEntry)}
}

// lockDuration returns the length of a lock after the given number of earlier
// locks: LockoutBase doubled once per earlier lock, capped at LockoutCap.
func lockDuration(locks int) time.Duration {
	d := LockoutBase
	for i := 0; i < locks && d < LockoutCap; i++ {
		d *= 2
	}
	if d > LockoutCap {
		d = LockoutCap
	}
	return d
}

// expired reports whether e can be forgotten: no active lock and quiet for
// long enough (a plain count for LockoutBase, a lock history for LockoutCap).
func (e *lockEntry) expired(now time.Time) bool {
	if now.Before(e.until) {
		return false
	}
	ttl := counterIdleTTL
	if e.locks > 0 {
		ttl = historyIdleTTL
	}
	return now.Sub(e.touched) >= ttl
}

// entry returns the entry for source key for a wrong guess, creating it when
// there is room after dropping expired entries. Otherwise it returns the shared
// overflow bucket and reports overflow. t.mu must be held.
func (t *lockTable) entry(key string, now time.Time) (e *lockEntry, overflow bool) {
	if e = t.m[key]; e != nil {
		if !e.expired(now) {
			return e, false
		}
		delete(t.m, key)
	}
	if len(t.m) >= t.maxKeys {
		t.evictExpired(now)
	}
	if len(t.m) >= t.maxKeys {
		// The shared bucket ages like any entry (an idle count or a lock
		// history is forgotten), but an active lock is never dropped.
		if t.overflow.expired(now) {
			t.overflow = lockEntry{}
		}
		return &t.overflow, true
	}
	e = &lockEntry{}
	t.m[key] = e
	// A new count expires after counterIdleTTL; move the sweep up if it would come later.
	if !t.nextSweep.IsZero() {
		if due := now.Add(counterIdleTTL); due.Before(t.nextSweep) {
			t.nextSweep = due
		}
	}
	return e, false
}

// evictExpired drops every expired entry and remembers the earliest time one
// could expire. t.mu must be held.
func (t *lockTable) evictExpired(now time.Time) {
	if now.Before(t.nextSweep) {
		return
	}
	var next time.Time
	for k, e := range t.m {
		if e.expired(now) {
			delete(t.m, k)
			continue
		}
		ttl := counterIdleTTL
		if e.locks > 0 {
			ttl = historyIdleTTL
		}
		due := e.touched.Add(ttl)
		if e.until.After(due) {
			due = e.until
		}
		if next.IsZero() || due.Before(next) {
			next = due
		}
	}
	t.nextSweep = next
}

// Locked reports whether source key is locked now, changing nothing.
func (t *lockTable) Locked(key string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.lockedAt(key, t.now())
}

// lockedAt reports whether source key is locked at time now. t.mu must be held.
func (t *lockTable) lockedAt(key string, now time.Time) bool {
	if e := t.m[key]; e != nil {
		return now.Before(e.until)
	}
	// A source the table could not hold is judged by the shared bucket.
	return len(t.m) >= t.maxKeys && now.Before(t.overflow.until)
}

// Fail counts one wrong guess from source key and locks it at LockoutAttempts;
// after a lock ends, the next wrong guess locks it again for twice as long.
func (t *lockTable) Fail(key string) lockEvent {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.failLocked(key)
}

// Reserve checks a source and counts one guess as wrong in a single step,
// returning false for a locked source. A guess that proves right is taken back
// by undoing that count.
func (t *lockTable) Reserve(key string) (lockEvent, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.lockedAt(key, t.now()) {
		return lockEvent{}, false
	}
	return t.failLocked(key), true
}

// failLocked counts one wrong guess from source key. t.mu must be held.
func (t *lockTable) failLocked(key string) lockEvent {
	now := t.now()
	e, over := t.entry(key, now)
	ev := lockEvent{overflowUsed: over, prevUntil: e.until, prevTouched: e.touched}
	if over && now.Sub(t.lastWarn) >= overflowWarnPeriod {
		t.lastWarn = now
		ev.overflowNew = true
	}
	if e.wrong < LockoutAttempts {
		e.wrong++
		ev.counted = true
	}
	e.touched = now
	ev.wrong = e.wrong
	if e.wrong >= LockoutAttempts {
		ev.locked, ev.duration = true, lockDuration(e.locks)
		e.until = now.Add(ev.duration)
		e.touched = e.until
		ev.lockUntil = e.until
		if e.locks < math.MaxInt {
			e.locks++
		}
	}
	return ev
}

// Refund undoes the count of one wrong guess that proved right, including any
// lock that count started; a lock since replaced by another guess is left alone.
func (t *lockTable) Refund(key string, ev lockEvent) {
	t.mu.Lock()
	defer t.mu.Unlock()
	e := t.m[key]
	if ev.overflowUsed {
		e = &t.overflow
	}
	if e == nil {
		return
	}
	if ev.counted && e.wrong > 0 {
		e.wrong--
	}
	if ev.locked && e.until.Equal(ev.lockUntil) {
		if e.locks > 0 {
			e.locks--
		}
		e.until, e.touched = ev.prevUntil, ev.prevTouched
	}
}

// Succeed forgets the lock history of source key and reports whether any was
// dropped. A source in the shared bucket is never reset.
func (t *lockTable) Succeed(key string) (hadHistory bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	e := t.m[key]
	if e == nil || t.now().Before(e.until) {
		return false
	}
	delete(t.m, key)
	return e.locks > 0
}

// Clear forgets one source (key) or every source and the overflow bucket (key
// ""), ending its locks and its doubling history. It returns how many active
// locks it ended.
func (t *lockTable) Clear(key string) int {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	n := 0
	if key != "" {
		if e := t.m[key]; e != nil {
			if now.Before(e.until) {
				n++
			}
			delete(t.m, key)
		}
		return n
	}
	for k, e := range t.m {
		if now.Before(e.until) {
			n++
		}
		delete(t.m, k)
	}
	if now.Before(t.overflow.until) {
		n++
	}
	t.overflow = lockEntry{}
	t.nextSweep = time.Time{}
	return n
}

// ClearWithin forgets every source inside prefix p, ending their locks and
// doubling history, and returns how many active locks it ended. It checks only
// the sources the table holds, so sources in the overflow bucket are not matched.
func (t *lockTable) ClearWithin(p netip.Prefix) int {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	n := 0
	for k, e := range t.m {
		var a netip.Addr
		if kp, err := netip.ParsePrefix(k); err == nil {
			a = kp.Addr()
		} else if a, err = netip.ParseAddr(k); err != nil {
			continue
		}
		if !p.Contains(a) {
			continue
		}
		if now.Before(e.until) {
			n++
		}
		delete(t.m, k)
	}
	return n
}

// newGuessBudget is the flood cap over all sources: it counts wrong guesses only.
func newGuessBudget(now func() time.Time) *limiter {
	return newLimiter(guessBudgetPerMin, RateWindow, 1, now)
}
