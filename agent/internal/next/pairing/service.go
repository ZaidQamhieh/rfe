// Package pairing provides device pairing, registration, login and bearer-token devices.
// A device pins the agent's TLS certificate fingerprint, is paired by a one-time code or an approve-on-PC request,
// and holds a revocable token stored only as a SHA-256 hash. Paired devices start browse-only, while a device that
// proved the account password bypasses file grants. The package has no HTTP: it returns errors carrying the OpenAPI error code.
package pairing

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// Code is eight characters from a 32-letter alphabet without look-alikes (about 40 bits).
const (
	CodeLength   = 8
	CodeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"

	tokenBytes          = 32 // bearer token: 256 random bits, hex encoded
	requestIDBytes      = 16
	challengeNonceBytes = 24
	clientNonceBytes    = 16 // the phone's nonce; its SHA-256 is the commitment
	uuidBytes           = 16
)

// A code is valid for DefaultCodeTTL unless the owner sets another up to MaxCodeTTL; a pair request expires after PairRequestTTL;
// a challenge nonce is single-use within NonceTTL.
const (
	DefaultCodeTTL = 60 * time.Minute
	MaxCodeTTL     = 30 * 24 * time.Hour
	PairRequestTTL = 2 * time.Minute
	NonceTTL       = 2 * time.Minute
)

// Rate limits count attempts per source address per window; the shared window for all sources is GlobalRateFactor times larger.
const (
	RateWindow              = time.Minute
	GlobalRateFactor        = 4
	LoginAttempts           = 10
	PairRequestAttempts     = 6
	PairPollAttempts        = 120 // polling every ~2 s for the request's lifetime is legitimate
	ChallengeAttempts       = 30
	AccountFailures         = 30 // failed password checks per account from one source (FR-20)
	AccountFailureWindow    = 15 * time.Minute
	maxLimiterKeys          = 10000
	maxOutstandingNonces    = 4096
	maxPairRequestBody      = 8 << 10
	MaxGenerateBodyBytes    = 1 << 20
	maxCodeInputBytes       = 64
	maxUsernameBytes        = 128
	MinPasswordRunes        = 8
	maxLabelRunes           = 40
	pairRequestRetention    = 10 * time.Minute
	unnamedDeviceLabel      = "unnamed-device"
	maxCodeMintAttempts     = 3
	deviceProofVersion      = "v2"
	pairRequestMaxPending   = PairQueueCap
	pairRequestMaxPerIP     = PairQueueCap
	pairRequestMaxCommitted = PairQueueCap
)

// Pending pairing queue: one live request per source, at most PairQueueCap at once; a request younger than PairQueueProtect is never evicted.
// A request is closed after PairTypedMismatches wrong typed codes.
const (
	PairQueueCap        = 64
	PairQueueProtect    = 60 * time.Second
	PairTypedMismatches = 5
	PairTypedMisses     = 5                // typed codes that fit no request before typed approval locks
	PairTypedLock       = 60 * time.Second // how long typed approval stays locked
	typedCodeDigits     = 8
)

// Audit action names for lockout, QR and typed-code events; none records a code, QR secret or token.
const (
	ActionPairLocked       = audit.ActionPairLocked
	ActionPairLockCleared  = audit.ActionPairLockCleared
	ActionPairLockReset    = audit.ActionPairLockReset
	ActionPairCodeMismatch = audit.ActionPairCodeMismatch
	ActionPairLockOverflow = audit.ActionPairLockOverflow
	ActionQRSpent          = audit.ActionQRSpent
	ActionQRClosed         = audit.ActionQRClosed
)

// Auditor records account and device events; a nil Auditor records nothing.
type Auditor interface {
	Try(ev audit.Event)
}

// Passwords hashes and checks account passwords.
type Passwords struct {
	Hash     func(password string) (string, error)
	Verify   func(hash, password string) bool
	Burn     func(password string) // spend the time of a check when no account exists
	MaxBytes int                   // longest accepted password
}

// Options configure a Service. Store is required; every other field has a
// default.
type Options struct {
	Store *store.DB
	// Fingerprint is the agent's TLS certificate SHA-256 (hex). Device proofs
	// are bound to it, and the match code is keyed by it.
	Fingerprint      string
	AgentName        string
	Address          string
	TailscaleAddress string

	Now             func() time.Time // default time.Now
	Rand            io.Reader        // default crypto/rand
	Audit           Auditor
	OnPairRequest   func(Prompt) // asks the owner to approve; may be nil
	Passwords       Passwords
	VerifySignature func(pubKeyB64, message, sigB64 string) bool
	ProofMessage    func(fingerprint, nonce string) string
}

// Service is the pairing service. It is safe for concurrent use.
type Service struct {
	o Options

	requestLim, revealLim           *dualLimiter
	loginLim, pollLim, challengeLim *limiter
	locks                           *lockTable // wrong code guesses per source (FR-16)
	gmu                             sync.Mutex // makes the lock check and the count of one guess a single step
	guessBudget                     *limiter   // wrong guesses per minute over all sources
	qr                              qrState    // the one live QR secret (FR-17)

	qmu              sync.Mutex     // serialises the pending queue and the typed-code counters
	mismatch         map[string]int // typed-code mismatches per request id
	typedMisses      int            // typed codes that fit no request (no id named), for the whole computer
	typedLockedUntil time.Time      // typed approval is refused until then
	accountFails     *limiter       // wrong passwords per (account, source), see failKey
	accountGate      *accountGate   // one password check per account every AccountCheckGap (FR-20)
	assertionLim     *limiter

	nmu    sync.Mutex
	nonces map[string]time.Time
}

// New builds a Service, fills the defaults and makes sure the store has its
// pairing tables.
func New(o Options) (*Service, error) {
	if o.Store == nil {
		return nil, fmt.Errorf("pairing: a store is required")
	}
	if err := o.Store.EnsurePairingSchema(); err != nil {
		return nil, err
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Rand == nil {
		o.Rand = rand.Reader
	}
	o.Fingerprint = strings.ToLower(o.Fingerprint)
	o.Passwords = o.Passwords.withDefaults()
	if o.VerifySignature == nil {
		o.VerifySignature = defaultVerifySignature
	}
	if o.ProofMessage == nil {
		o.ProofMessage = defaultProofMessage
	}
	now := o.Now
	return &Service{
		o:            o,
		locks:        newLockTable(MaxSourceEntries, now),
		guessBudget:  newGuessBudget(now),
		mismatch:     make(map[string]int),
		requestLim:   newDualLimiter(PairRequestAttempts, RateWindow, GlobalRateFactor, maxLimiterKeys, now),
		revealLim:    newDualLimiter(PairRequestAttempts*GlobalRateFactor, RateWindow, GlobalRateFactor, maxLimiterKeys, now),
		loginLim:     newLimiter(LoginAttempts, RateWindow, maxLimiterKeys, now),
		pollLim:      newLimiter(PairPollAttempts, RateWindow, maxLimiterKeys, now),
		challengeLim: newLimiter(ChallengeAttempts, RateWindow, maxLimiterKeys, now),
		accountFails: newLimiter(AccountFailures, AccountFailureWindow, maxLimiterKeys, now),
		accountGate:  newAccountGate(now),
		assertionLim: newLimiter(assertionIssueRate, time.Minute, maxLimiterKeys, now),
		nonces:       make(map[string]time.Time),
	}, nil
}

// unixNow returns the injected clock's time in Unix seconds.
func (s *Service) unixNow() int64 { return s.o.Now().Unix() }

// audit records an owner-caused event; a nil Auditor drops it.
func (s *Service) audit(action, actor, target, detail string) {
	s.auditAs(audit.ClassOwner, action, actor, target, detail)
}

// auditAs records an event under the retention class of its actor (anonymous or device),
// so one class cannot evict another's rows.
func (s *Service) auditAs(class, action, actor, target, detail string) {
	if s.o.Audit != nil {
		s.o.Audit.Try(audit.Event{Action: action, Actor: actor, Target: target, Detail: detail, Class: class})
	}
}

// randomBytes reads n bytes from the injected random source.
func (s *Service) randomBytes(n int) ([]byte, error) {
	b := make([]byte, n)
	if _, err := io.ReadFull(s.o.Rand, b); err != nil {
		return nil, fmt.Errorf("pairing: random source: %w", err)
	}
	return b, nil
}

// randomHex returns n random bytes as lowercase hex.
func (s *Service) randomHex(n int) (string, error) {
	b, err := s.randomBytes(n)
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// newDeviceID returns a random version-4 UUID string.
func (s *Service) newDeviceID() (string, error) {
	b, err := s.randomBytes(uuidBytes)
	if err != nil {
		return "", err
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b)
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:], nil
}

// newCredentials mints a device id and a bearer token. The token is returned
// once; only its hash goes to the store.
func (s *Service) newCredentials() (id, token string, err error) {
	if id, err = s.newDeviceID(); err != nil {
		return "", "", err
	}
	token, err = s.randomHex(tokenBytes)
	return id, token, err
}

// hashCode returns the stored form of a pairing code, so lookups never touch the secret itself.
func hashCode(code string) string {
	return store.HashToken(code)
}

// sanitizeLabel cleans an unauthenticated device name: it drops control characters and cuts it to maxLabelRunes,
// and replaces a name that looks like the local owner's audit prefix with the unnamed label.
func sanitizeLabel(s string) string {
	out := make([]rune, 0, maxLabelRunes)
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			continue
		}
		out = append(out, r)
		if len(out) == maxLabelRunes {
			break
		}
	}
	if len(out) == 0 || startsLikeLocalActor(string(out)) {
		return unnamedDeviceLabel
	}
	return string(out)
}

// localActorPrefix starts the audit actor of the local owner ("local:<uid>").
const localActorPrefix = "local:"

// startsLikeLocalActor reports whether a name could pass for the local owner:
// it starts with localActorPrefix after spaces, in any letter case.
func startsLikeLocalActor(s string) bool {
	s = strings.TrimSpace(s)
	return len(s) >= len(localActorPrefix) && strings.EqualFold(s[:len(localActorPrefix)], localActorPrefix)
}

// PairResult is the result of a successful pairing, registration or login.
// DeviceToken is the only copy of the token.
type PairResult struct {
	DeviceToken      string
	DeviceID         string
	AgentName        string
	CertFingerprint  string
	Address          string
	TailscaleAddress string
}

// result builds a PairResult for a device and its token.
func (s *Service) result(deviceID, token string) PairResult {
	return PairResult{
		DeviceToken: token, DeviceID: deviceID, AgentName: s.o.AgentName,
		CertFingerprint: s.o.Fingerprint, Address: s.o.Address, TailscaleAddress: s.o.TailscaleAddress,
	}
}
