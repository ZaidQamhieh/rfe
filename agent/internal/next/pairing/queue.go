package pairing

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// admitRequest admits a request from src; when the queue is full it closes the oldest request of the busiest
// source that is at least PairQueueProtect old, or refuses it with PAIR_BUSY (429).
func (s *Service) admitRequest(src string, now time.Time) error {
	live, err := s.o.Store.ListLivePairRequests(now.Unix())
	if err != nil {
		return err
	}
	counts := make(map[string]int, len(live))
	for _, r := range live {
		counts[sourceKey(r.RemoteIP)]++
	}
	if counts[src] > 0 {
		return ErrPairBusy
	}
	if len(live) < PairQueueCap {
		return nil
	}
	var victim *store.PairRequest
	best := 0
	for i := range live { // oldest first, so a tie keeps the oldest
		r := &live[i]
		if now.Unix()-r.Created < int64(PairQueueProtect/time.Second) {
			continue
		}
		if c := counts[sourceKey(r.RemoteIP)]; c > best {
			victim, best = r, c
		}
	}
	if victim == nil {
		return ErrPairBusy
	}
	if err := s.o.Store.ClosePairRequest(victim.ID); err != nil && !errors.Is(err, store.ErrPairRequestGone) {
		return err
	}
	delete(s.mismatch, victim.ID)
	return nil
}

// matchDigits is a request's match code without its space.
func (s *Service) matchDigits(r store.PairRequest) (string, error) {
	sas, err := SAS(s.o.Fingerprint, r.ClientNonce, r.ID)
	if err != nil {
		return "", err
	}
	return strings.ReplaceAll(sas, " ", ""), nil
}

// sameCodeAs lists the pending requests other than pr that have the same match code as pr, id first.
func (s *Service) sameCodeAs(pr store.PairRequest, pending []store.PairRequest) (bool, error) {
	mine, err := s.matchDigits(pr)
	if err != nil {
		return false, err
	}
	for _, o := range pending {
		if o.ID == pr.ID {
			continue
		}
		d, err := s.matchDigits(o)
		if err != nil {
			return false, err
		}
		if equalSecret(d, mine) {
			return true, nil
		}
	}
	return false, nil
}

// refuseDuplicateCode refuses to approve request id while another waiting request shows the same match code.
// An unknown id is not refused here.
func (s *Service) refuseDuplicateCode(id string) error {
	s.qmu.Lock()
	defer s.qmu.Unlock()
	pending, err := s.o.Store.ListPendingPairRequests(s.unixNow())
	if err != nil {
		return err
	}
	for _, r := range pending {
		if r.ID != id {
			continue
		}
		dup, err := s.sameCodeAs(r, pending)
		if err != nil {
			return err
		}
		if dup {
			return ErrAmbiguousMatch
		}
	}
	return nil
}

// normalizeTyped keeps the digits of the typed input and requires exactly 8 of them.
func normalizeTyped(typed string) (string, bool) {
	var b strings.Builder
	for _, r := range typed {
		switch {
		case r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == ' ' || r == '-':
		default:
			return "", false
		}
		if b.Len() > typedCodeDigits {
			return "", false
		}
	}
	return b.String(), b.Len() == typedCodeDigits
}

// ApproveTyped approves the waiting request matching the typed code (only the named id when one is given).
// It refuses duplicate codes, counts misses and mismatches toward the lockouts, and returns the approved id.
func (s *Service) ApproveTyped(by Actor, id, typed string) (string, error) {
	if !isLocalOwner(by) {
		return "", ErrLocalOnly
	}
	digits, ok := normalizeTyped(typed)
	if !ok {
		return "", badRequest(fmt.Sprintf("the match code is %d digits", typedCodeDigits))
	}
	s.qmu.Lock()
	defer s.qmu.Unlock()
	if s.o.Now().Before(s.typedLockedUntil) {
		return "", ErrLocked
	}
	pending, err := s.o.Store.ListPendingPairRequests(s.unixNow())
	if err != nil {
		return "", err
	}
	live := make(map[string]bool, len(pending))
	for _, r := range pending {
		live[r.ID] = true
	}
	for k := range s.mismatch { // a request that ended or was evicted leaves no count behind
		if !live[k] {
			delete(s.mismatch, k)
		}
	}
	var tried []store.PairRequest
	var matches []string
	for _, r := range pending {
		d, err := s.matchDigits(r)
		if err != nil {
			return "", err
		}
		if equalSecret(d, digits) { // every request is compared, so the time does not tell which one fits
			matches = append(matches, r.ID)
		}
		if id == "" || r.ID == id {
			tried = append(tried, r)
		}
	}
	if id != "" && len(tried) == 0 {
		return "", ErrNotFound
	}
	if len(matches) > 1 && (id == "" || containsID(matches, id)) {
		return "", ErrAmbiguousMatch
	}
	if len(matches) == 1 && (id == "" || matches[0] == id) {
		if err := s.o.Store.DecidePairRequest(matches[0], true, s.unixNow()); err != nil {
			if errors.Is(err, store.ErrPairRequestGone) {
				return "", ErrNotFound
			}
			return "", err
		}
		delete(s.mismatch, matches[0])
		s.typedMisses = 0
		s.audit(audit.ActionPairRequestApproved, by.AuditName(), matches[0], "approved by "+by.AuditName()+" with the typed match code")
		return matches[0], nil
	}
	if id == "" {
		// A code that matches no request is counted once, not against every waiting request.
		s.typedMisses++
		s.auditAs(audit.ClassAnonymous, ActionPairCodeMismatch, by.AuditName(), "", fmt.Sprintf("typed match code fit no waiting request (%d of %d)", s.typedMisses, PairTypedMisses))
		if s.typedMisses >= PairTypedMisses {
			s.typedMisses = 0
			s.typedLockedUntil = s.o.Now().Add(PairTypedLock)
			s.auditAs(audit.ClassAnonymous, ActionPairCodeMismatch, by.AuditName(), "", fmt.Sprintf("typed approval locked for %s", PairTypedLock))
		}
		return "", ErrTypedMismatch
	}
	for _, r := range tried {
		s.mismatch[r.ID]++
		n := s.mismatch[r.ID]
		s.auditAs(audit.ClassAnonymous, ActionPairCodeMismatch, by.AuditName(), r.ID, fmt.Sprintf("typed match code did not fit (%d of %d)", n, PairTypedMismatches))
		if n >= PairTypedMismatches {
			if err := s.o.Store.DecidePairRequest(r.ID, false, s.unixNow()); err != nil && !errors.Is(err, store.ErrPairRequestGone) {
				return "", err
			}
			delete(s.mismatch, r.ID)
			s.audit(audit.ActionPairRequestRejected, by.AuditName(), r.ID, fmt.Sprintf("closed after %d typed mismatches", PairTypedMismatches))
		}
	}
	return "", ErrTypedMismatch
}

// containsID reports whether ids holds id.
func containsID(ids []string, id string) bool {
	for _, v := range ids {
		if v == id {
			return true
		}
	}
	return false
}
