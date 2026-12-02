package pairing

import (
	"sync"
	"time"
)

// Account password guessing is bounded by two rules:
//
//   - a failure counter per (account, source) locks that source out of that account once its failures exceed the limit within the window, so guessers cannot lock the owner out from another address;
//   - a serialised gate per account allows at most one password check every AccountCheckGap across all sources, a hard ceiling of 1800 checks an hour. A check that does not get the slot is refused at once; nothing waits.
const (
	// AccountCheckGap is the shortest time between two password checks on one account.
	AccountCheckGap = 2 * time.Second
	// gateInterest is how long a refused source keeps its place in the line: it is "waiting" for that long after
	// its last attempt, then forgotten.
	gateInterest = 2 * AccountCheckGap
	// maxGateAccounts bounds the accounts the gate tracks at once; further names share one gate.
	maxGateAccounts = 1024
	// maxGateSources bounds the waiting sources per account; a new one pushes out the one that spoke longest ago.
	maxGateSources = 256
	// gateOverflowKey is the shared gate of the accounts that did not fit; no user name can equal it.
	gateOverflowKey = "\x00overflow"
)

// accountGate serialises password checks per account and hands the slots round-robin between sources.
type accountGate struct {
	mu       sync.Mutex
	now      func() time.Time
	accounts map[string]*gateAccount
}

// gateAccount is one account's gate: when the next check may run and which sources are waiting for it.
type gateAccount struct {
	next    time.Time
	seq     uint64 // arrival order of sources that were never served
	sources map[string]*gateSource
}

// gateSource is one source's place in an account's line.
type gateSource struct {
	seen    time.Time // its last attempt
	granted time.Time // when it last got the slot; meaningful once served
	served  bool
	seq     uint64
}

// newAccountGate returns an empty gate over the given clock.
func newAccountGate(now func() time.Time) *accountGate {
	return &accountGate{now: now, accounts: make(map[string]*gateAccount)}
}

// acquire asks for account's slot on behalf of source. It returns true when one password check may run now; otherwise it returns false and how long to wait. It never blocks.
// A source not served yet goes first, oldest arrival first, then served sources in the order they were last served.
func (g *accountGate) acquire(account, source string) (bool, time.Duration) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	a := g.account(account, now)
	a.prune(now)
	e := a.sources[source]
	if e == nil {
		if len(a.sources) >= maxGateSources {
			a.dropQuietest()
		}
		a.seq++
		e = &gateSource{seq: a.seq}
		a.sources[source] = e
	}
	e.seen = now
	if now.Before(a.next) {
		return false, a.next.Sub(now)
	}
	if a.first() != e {
		return false, AccountCheckGap
	}
	e.served, e.granted = true, now
	a.next = now.Add(AccountCheckGap)
	return true, 0
}

// account returns the gate of the named account, creating it, or the shared overflow gate when the table is full.
// The caller holds g.mu.
func (g *accountGate) account(name string, now time.Time) *gateAccount {
	if a := g.accounts[name]; a != nil {
		return a
	}
	if len(g.accounts) >= maxGateAccounts {
		g.sweep(now)
	}
	if len(g.accounts) >= maxGateAccounts {
		name = gateOverflowKey
		if a := g.accounts[name]; a != nil {
			return a
		}
	}
	a := &gateAccount{sources: make(map[string]*gateSource)}
	g.accounts[name] = a
	return a
}

// sweep drops the gates that have no waiting source and no running slot; the caller holds g.mu.
func (g *accountGate) sweep(now time.Time) {
	for k, a := range g.accounts {
		a.prune(now)
		if len(a.sources) == 0 && !now.Before(a.next) && k != gateOverflowKey {
			delete(g.accounts, k)
		}
	}
}

// prune forgets the sources that have not asked within gateInterest.
func (a *gateAccount) prune(now time.Time) {
	for k, e := range a.sources {
		if now.Sub(e.seen) > gateInterest {
			delete(a.sources, k)
		}
	}
}

// first returns the waiting source whose turn it is.
func (a *gateAccount) first() *gateSource {
	var best *gateSource
	for _, e := range a.sources {
		if best == nil || e.before(best) {
			best = e
		}
	}
	return best
}

// before reports whether e is ahead of o in the line.
func (e *gateSource) before(o *gateSource) bool {
	switch {
	case e.served != o.served:
		return !e.served
	case !e.served:
		return e.seq < o.seq
	case !e.granted.Equal(o.granted):
		return e.granted.Before(o.granted)
	}
	return e.seq < o.seq
}

// dropQuietest forgets the source that asked longest ago, to make room for a new one.
func (a *gateAccount) dropQuietest() {
	var key string
	var oldest *gateSource
	for k, e := range a.sources {
		if oldest == nil || e.seen.Before(oldest.seen) {
			key, oldest = k, e
		}
	}
	delete(a.sources, key)
}

// accountSourceKey is the key of the failure counter of one account at one source.
func accountSourceKey(account, remote string) string { return account + "\x00" + sourceKey(remote) }

// beginPasswordCheck starts a password check on an account. A source locked for this account is refused, and otherwise the check must win the account's slot.
// It returns the counter key to charge when the password is wrong. A refusal is ErrRateLimited, or a RetryError carrying the seconds to wait for the gate.
// The account is the lower-cased user name, whether or not it exists.
func (s *Service) beginPasswordCheck(account, remote string) (string, error) {
	key := accountSourceKey(account, remote)
	if s.accountFails.Exhausted(key) {
		return "", &RetryError{Err: ErrRateLimited, After: s.accountFails.retryAfter(key)}
	}
	if ok, wait := s.accountGate.acquire(account, sourceKey(remote)); !ok {
		return "", &RetryError{Err: ErrRateLimited, After: max(wait, time.Second)}
	}
	return key, nil
}
