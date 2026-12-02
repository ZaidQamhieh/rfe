package pairing

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// PollNonceHeader is the request header that carries the poll nonce.
// The `nonce` query parameter is also accepted during the transition.
const PollNonceHeader = "X-RFE-Pair-Nonce"

// PollNonce returns the nonce from the header when it is set, otherwise from the query parameter.
func PollNonce(header, query string) string {
	if header != "" {
		return header
	}
	return query
}

// Prompt is what the owner is asked to approve at the PC.
type Prompt struct {
	ID    string
	Label string
	SAS   string // short match code, "1234 5678"
	IP    string
	TTL   time.Duration
	// Replaces is the already paired device that approval takes over (new key, new token, browse-only access);
	// empty for a new phone.
	Replaces string
}

// matchCodeDigits and matchCodeGroup shape the match code: 8 decimal digits in
// two groups of 4.
const (
	matchCodeModulus = 100_000_000
	matchCodeGroup   = 10_000
	matchCodeLabel   = "rfe-pair-sas\n"
)

// SAS derives the short match code both sides show, keyed by the certificate fingerprint the phone saw
// and the phone's committed nonce, so a relay cannot produce the same code.
func SAS(fingerprintHex, clientNonceHex, requestID string) (string, error) {
	fp, err := hex.DecodeString(fingerprintHex)
	if err != nil || len(fp) != sha256.Size {
		return "", errors.New("bad fingerprint")
	}
	nonce, err := hex.DecodeString(clientNonceHex)
	if err != nil || len(nonce) != clientNonceBytes {
		return "", errors.New("bad client nonce")
	}
	mac := hmac.New(sha256.New, fp)
	mac.Write([]byte(matchCodeLabel))
	mac.Write(nonce)
	mac.Write([]byte(requestID))
	n := binary.BigEndian.Uint64(mac.Sum(nil)[:8]) % matchCodeModulus
	return fmt.Sprintf("%04d %04d", n/matchCodeGroup, n%matchCodeGroup), nil
}

// normHex lowercases a hex string, so case differences compare equal, and reports whether it decodes to wantBytes bytes.
func normHex(s string, wantBytes int) (string, bool) {
	b, err := hex.DecodeString(s)
	if err != nil || len(b) != wantBytes {
		return "", false
	}
	return hex.EncodeToString(b), true
}

// equalSecret compares two secrets in constant time.
func equalSecret(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// pairRequestLimits are the caps on waiting requests.
func pairRequestLimits() store.PairRequestLimits {
	return store.PairRequestLimits{
		MaxPending: pairRequestMaxPending, MaxCommittedPerIP: pairRequestMaxPerIP, MaxCommitted: pairRequestMaxCommitted,
		RetentionSecs: int64(pairRequestRetention / time.Second),
	}
}

// RequestInput is a phone's pair request; its NonceCommit is the hex SHA-256 of the 16-byte nonce the phone reveals later.
type RequestInput struct {
	Label       string
	DeviceID    string
	PublicKey   string
	Nonce       string
	Signature   string
	NonceCommit string
	RemoteIP    string
}

// RequestCreated is the answer to a new request.
type RequestCreated struct {
	RequestID        string
	ExpiresInSeconds int64
}

// CreateRequest records a pair request once the device proof is verified; the owner is asked only after the nonce is revealed.
func (s *Service) CreateRequest(in RequestInput) (RequestCreated, error) {
	if !s.requestLim.Allow(in.RemoteIP) {
		return RequestCreated{}, ErrRateLimited
	}
	// A request is accepted only while pairing is open, so an unsolicited request cannot fill the queue.
	if !s.pairingOpen(s.o.Now()) {
		return RequestCreated{}, ErrPairingClosed
	}
	commit, ok := normHex(in.NonceCommit, sha256.Size)
	if !ok {
		return RequestCreated{}, badRequest("clientNonceCommit (hex SHA-256 of the client nonce) is required - update the app")
	}
	if err := s.verifyProof(Proof{DeviceID: in.DeviceID, PublicKey: in.PublicKey, Nonce: in.Nonce, Signature: in.Signature}, rePinOnKeyChange); err != nil {
		return RequestCreated{}, err
	}
	id, err := s.randomHex(requestIDBytes)
	if err != nil {
		return RequestCreated{}, err
	}
	now := s.o.Now()
	s.qmu.Lock()
	defer s.qmu.Unlock()
	if err := s.admitRequest(sourceKey(in.RemoteIP), now); err != nil {
		return RequestCreated{}, err
	}
	err = s.o.Store.CreatePairRequest(store.PairRequest{
		ID: id, Label: sanitizeLabel(in.Label), ClientID: in.DeviceID, PublicKey: in.PublicKey,
		NonceCommit: commit, RemoteIP: in.RemoteIP, Created: now.Unix(), Expires: now.Add(PairRequestTTL).Unix(),
	}, now.Unix(), pairRequestLimits())
	if errors.Is(err, store.ErrTooManyPairRequests) {
		return RequestCreated{}, ErrPairBusy
	}
	if err != nil {
		return RequestCreated{}, err
	}
	return RequestCreated{RequestID: id, ExpiresInSeconds: int64(PairRequestTTL / time.Second)}, nil
}

// replaces returns the device an approval for clientID with publicKey would take over (a different pinned key or a revoked row),
// or "" when it is a new phone or re-pairs with its own key.
func (s *Service) replaces(clientID, publicKey string) (string, error) {
	d, err := s.o.Store.DeviceByClientID(clientID)
	if err != nil || d == nil {
		return "", err
	}
	if d.Revoked || (d.PublicKey != "" && d.PublicKey != publicKey) {
		return d.Label, nil
	}
	return "", nil
}

// Reveal takes the phone's nonce, checks it against the commitment, derives the match code and asks the owner.
// Unknown ids, wrong nonces and requests not awaiting a reveal all look the same, so ids cannot be probed.
func (s *Service) Reveal(id, clientNonce, remote string) error {
	if !s.revealLim.Allow(remote) {
		return ErrRateLimited
	}
	nonce, ok := normHex(clientNonce, clientNonceBytes)
	if !ok {
		return badRequest("clientNonce must be 16 random bytes, hex encoded")
	}
	pr, found, err := s.o.Store.GetPairRequest(id, s.unixNow())
	if err != nil {
		return err
	}
	raw, _ := hex.DecodeString(nonce)
	sum := sha256.Sum256(raw)
	if !found || pr.Status != store.PairCommitted || !equalSecret(hex.EncodeToString(sum[:]), strings.ToLower(pr.NonceCommit)) {
		return ErrNotFound
	}
	sas, err := SAS(s.o.Fingerprint, nonce, id)
	if err != nil {
		return err
	}
	replaces, err := s.replaces(pr.ClientID, pr.PublicKey)
	if err != nil {
		return err
	}
	pr, err = s.o.Store.RevealPairRequest(id, nonce, s.unixNow(), pairRequestMaxPending)
	switch {
	case errors.Is(err, store.ErrPairRequestGone):
		return ErrNotFound
	case errors.Is(err, store.ErrTooManyPairRequests):
		return ErrPairBusy
	case err != nil:
		return err
	}
	if s.o.OnPairRequest != nil {
		s.o.OnPairRequest(Prompt{ID: id, Label: pr.Label, SAS: sas, IP: remote, TTL: time.Unix(pr.Expires, 0).Sub(s.o.Now()), Replaces: replaces})
	}
	return nil
}

// Poll statuses.
const (
	StatusPending  = store.PairPending
	StatusRejected = store.PairRejected
	StatusApproved = store.PairApproved
)

// PollResult is the answer to a poll. Pair is set only with StatusApproved and
// carries the token, which is handed out once.
type PollResult struct {
	Status string
	Pair   *PairResult
}

// Poll answers a request's poll. The nonce must match the one revealed, or the answer is NOT_FOUND, as for an unknown id.
// An approved request is collected exactly once: its token is minted and its device written in one transaction.
func (s *Service) Poll(id, nonce, remote string) (PollResult, error) {
	if !s.pollLim.Allow(sourceKey(remote)) {
		return PollResult{}, ErrRateLimited
	}
	pr, found, err := s.o.Store.GetPairRequest(id, s.unixNow())
	if err != nil {
		return PollResult{}, err
	}
	if !found || pr.ClientNonce == "" || !equalSecret(pr.ClientNonce, strings.ToLower(nonce)) {
		return PollResult{}, ErrNotFound
	}
	switch pr.Status {
	case store.PairPending:
		return PollResult{Status: StatusPending}, nil
	case store.PairRejected:
		return PollResult{Status: StatusRejected}, nil
	case store.PairApproved:
		return s.collect(id, remote)
	}
	return PollResult{}, ErrNotFound
}

// collect turns an approved request into a device and its token.
func (s *Service) collect(id, remote string) (PollResult, error) {
	deviceID, token, err := s.newCredentials()
	if err != nil {
		return PollResult{}, err
	}
	pr, saved, ok, err := s.o.Store.CompleteApprovedPairRequest(id, store.DeviceSpec{
		ID: deviceID, TokenHash: store.HashToken(token), Now: s.unixNow(),
	})
	if err != nil {
		return PollResult{}, err
	}
	if !ok {
		return PollResult{}, ErrNotFound
	}
	detail := "approved at the computer, from " + pr.RemoteIP
	if saved.Replaced {
		detail += replacedNote
	}
	s.auditAs(audit.ClassDevice, audit.ActionPair, pr.Label, saved.ID, detail)
	res := s.result(saved.ID, token)
	return PollResult{Status: StatusApproved, Pair: &res}, nil
}

// PendingRequest is one request waiting for the owner's answer.
type PendingRequest struct {
	ID        string
	Label     string
	MatchCode string
	RemoteIP  string
	Replaces  string
	ExpiresAt time.Time
}

// ListPending returns the requests waiting for an answer, oldest first. Only an
// admin may see them.
func (s *Service) ListPending(by Actor) ([]PendingRequest, error) {
	if !by.Admin {
		return nil, ErrForbidden
	}
	list, err := s.o.Store.ListPendingPairRequests(s.unixNow())
	if err != nil {
		return nil, err
	}
	out := make([]PendingRequest, 0, len(list))
	for _, pr := range list {
		sas, err := SAS(s.o.Fingerprint, pr.ClientNonce, pr.ID)
		if err != nil {
			return nil, err
		}
		rep, err := s.replaces(pr.ClientID, pr.PublicKey)
		if err != nil {
			return nil, err
		}
		out = append(out, PendingRequest{ID: pr.ID, Label: pr.Label, MatchCode: sas, RemoteIP: pr.RemoteIP, Replaces: rep, ExpiresAt: time.Unix(pr.Expires, 0).UTC()})
	}
	return out, nil
}

// Decide approves or rejects a waiting request. Only an admin may, and a gone, expired or already answered request is NOT_FOUND.
// A recorded answer writes one audit row naming the answerer, never the match code.
func (s *Service) Decide(by Actor, id string, approve bool) error {
	if !by.Admin {
		return ErrForbidden
	}
	if approve {
		if err := s.refuseDuplicateCode(id); err != nil {
			return err
		}
	}
	err := s.o.Store.DecidePairRequest(id, approve, s.unixNow())
	if errors.Is(err, store.ErrPairRequestGone) {
		return &Error{Code: ErrNotFound.Code, Status: ErrNotFound.Status, Message: "pairing request not found, expired or already answered"}
	}
	if err != nil {
		return err
	}
	if approve {
		s.audit(audit.ActionPairRequestApproved, by.AuditName(), id, "approved by "+by.AuditName())
	} else {
		s.audit(audit.ActionPairRequestRejected, by.AuditName(), id, "rejected by "+by.AuditName())
	}
	return nil
}
