package pairing

import (
	"fmt"
	"net/netip"
	"strings"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
)

// refuseLocked refuses a locked source before any code check, with the same
// reply each time, without counting the attempt.
func (s *Service) refuseLocked(remote string) error {
	if s.locks.Locked(sourceKey(remote)) {
		return ErrLocked
	}
	return nil
}

// guessTicket tracks one attempt to use a pairing code or QR secret. Its
// wrong-guess count is taken when the ticket is issued and given back if the
// code proves right.
type guessTicket struct {
	s      *Service
	key    string
	viaQR  bool
	ev     lockEvent
	budget time.Time // window of the flood budget the guess was counted in
	done   bool
}

// beginGuess checks, in order, the source lock, the live QR secret (compared in
// constant time, passing regardless of the flood budget) and the shared
// wrong-guess budget, then counts the attempt as wrong.
func (s *Service) beginGuess(remote, code string) (*guessTicket, error) {
	key := sourceKey(remote)
	s.gmu.Lock()
	defer s.gmu.Unlock()
	if s.locks.Locked(key) {
		return nil, ErrLocked
	}
	if s.qr.match(code, s.o.Now()) {
		return &guessTicket{s: s, key: key, viaQR: true}, nil
	}
	if s.guessBudget.Exhausted("") {
		return nil, &RetryError{Err: ErrRateLimited, After: s.guessBudget.retryAfter("")}
	}
	ev, ok := s.locks.Reserve(key)
	if !ok {
		return nil, ErrLocked
	}
	_, start := s.guessBudget.hit("")
	return &guessTicket{s: s, key: key, ev: ev, budget: start}, nil
}

// wrong keeps the count and writes the audit rows for a new lock or a full
// table, holding the source and lock length but never the guess. A QR secret
// rejected by the store is counted the same way.
func (t *guessTicket) wrong() {
	if t.done {
		return
	}
	t.done = true
	t.s.gmu.Lock()
	if t.viaQR {
		t.ev = t.s.locks.Fail(t.key)
		t.s.guessBudget.Allow("")
	}
	t.s.gmu.Unlock()
	if t.ev.locked {
		t.s.auditAs(audit.ClassAnonymous, ActionPairLocked, "", t.key, fmt.Sprintf("locked for %s after %d wrong guesses", t.ev.duration, t.ev.wrong))
	}
	if t.ev.overflowNew {
		t.s.auditAs(audit.ClassAnonymous, ActionPairLockOverflow, "", "", "the lock table is full of active locks; new sources share one bucket")
	}
}

// release gives back the count taken when the ticket was issued, unless a
// verdict on the code was reached; it does nothing after a verdict.
func (t *guessTicket) release() {
	if t.done {
		return
	}
	t.done = true
	if t.viaQR {
		return
	}
	t.s.gmu.Lock()
	defer t.s.gmu.Unlock()
	t.s.locks.Refund(t.key, t.ev)
	t.s.guessBudget.refund("", t.budget)
}

// right ends a correct code or QR secret: it gives back the count, forgets the
// source's lock history (writing one pair.lock_reset row if it had one) and
// spends a QR secret.
func (t *guessTicket) right(code string) {
	t.release()
	if t.s.locks.Succeed(t.key) {
		t.s.auditAs(audit.ClassDevice, ActionPairLockReset, "", t.key, "lock history reset by a correct code")
	}
	if t.viaQR {
		t.s.qrSpent(code)
	}
}

// isLocalOwner reports whether by is the owner at the computer: an admin that is
// not a device and carries the local owner's name.
func isLocalOwner(by Actor) bool {
	return by.Admin && by.DeviceID == "" && startsLikeLocalActor(by.Name)
}

// clearTarget is what a clear request names: one source (key), every source
// whose address lies in a wider prefix (wide), or every source (both empty).
type clearTarget struct {
	key  string
	wide netip.Prefix
}

// parseSource turns an address or prefix the owner names into a clear target: an
// address, a prefix no wider than a source, or a wider prefix such as
// "2001:db8::/32" (every source inside it). An empty string means every source.
func parseSource(v string) (clearTarget, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return clearTarget{}, nil
	}
	if p, err := netip.ParsePrefix(v); err == nil {
		p = p.Masked()
		if a := p.Addr(); a.Is4In6() && p.Bits() >= 96 {
			p = netip.PrefixFrom(a.Unmap(), p.Bits()-96)
		}
		if p.Bits() >= sourceBits(p.Addr()) {
			return clearTarget{key: sourceKey(p.Addr().String())}, nil
		}
		return clearTarget{wide: p}, nil
	}
	if k := sourceKey(v); k != unknownSource {
		return clearTarget{key: k}, nil
	}
	return clearTarget{}, badRequest("source must be an IP address or a prefix such as 2001:db8:1:2::/64")
}

// sourceBits is how many leading bits of an address make one source: the whole of an
// IPv4 address, the /64 of an IPv6 one.
func sourceBits(a netip.Addr) int {
	if a.Is4() {
		return 32
	}
	return ipv6PrefixBits
}

// ClearLocks ends the lock and doubling history of one source, or of every
// source when source is empty. Only the local owner may call it; it returns the
// number of active locks ended and writes one pair.lock_cleared row.
func (s *Service) ClearLocks(by Actor, source string) (int, error) {
	if !isLocalOwner(by) {
		return 0, ErrLocalOnly
	}
	tg, err := parseSource(source)
	if err != nil {
		return 0, err
	}
	var n int
	target := "all"
	switch {
	case tg.wide.IsValid():
		n, target = s.locks.ClearWithin(tg.wide), tg.wide.String()
	case tg.key != "":
		n, target = s.locks.Clear(tg.key), tg.key
	default:
		n = s.locks.Clear("")
	}
	s.audit(ActionPairLockCleared, by.AuditName(), target, fmt.Sprintf("cleared %d active lock(s) by %s", n, by.AuditName()))
	return n, nil
}
