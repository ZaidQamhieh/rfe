package pairing

import (
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"sync"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// A QR secret is at least 128 bits of crypto/rand, expires after a capped lifetime, is spent once,
// and only one is live at a time. A wrong guess never touches it.
const (
	QRSecretBytes    = 16 // 128 bits, hex encoded in the QR
	minQRSecretBytes = 16
	MaxQRTTL         = 5 * time.Minute
)

// ErrQRSecretTooShort is returned when a QR secret would be under 128 bits.
var ErrQRSecretTooShort = errors.New("pairing: QR secret is shorter than 16 bytes")

// liveQR holds the SHA-256 of the live secret, compared in constant time, and when it ends,
// so the secret itself is never kept.
type liveQR struct {
	digest    [sha256.Size]byte
	storeHash string
	expires   time.Time
}

// qrState holds the one live QR under a lock.
type qrState struct {
	mintMu sync.Mutex // serialises minting and closing, which change the store and then the state
	mu     sync.Mutex
	live   *liveQR
}

// match reports whether code is the live QR secret, comparing in constant time even when no QR is live.
func (q *qrState) match(code string, now time.Time) bool {
	sum := sha256.Sum256([]byte(code))
	q.mu.Lock()
	defer q.mu.Unlock()
	l := q.live
	var cur [sha256.Size]byte
	if l != nil {
		cur = l.digest
	}
	eq := subtle.ConstantTimeCompare(sum[:], cur[:]) == 1
	return eq && l != nil && now.Before(l.expires)
}

// spend atomically removes the live QR if code is its secret and it has not ended, and reports whether it did.
func (q *qrState) spend(code string, now time.Time) bool {
	sum := sha256.Sum256([]byte(code))
	q.mu.Lock()
	defer q.mu.Unlock()
	l := q.live
	var cur [sha256.Size]byte
	if l != nil {
		cur = l.digest
	}
	if subtle.ConstantTimeCompare(sum[:], cur[:]) != 1 || l == nil || !now.Before(l.expires) {
		return false
	}
	q.live = nil
	return true
}

// pairingOpen reports whether a QR secret is live and has not ended.
func (s *Service) pairingOpen(now time.Time) bool {
	l := s.qr.current()
	return l != nil && now.Before(l.expires)
}

// current returns the live QR (nil when there is none) and leaves it live.
func (q *qrState) current() *liveQR {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.live
}

// set makes l the live QR.
func (q *qrState) set(l *liveQR) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.live = l
}

// clearIf forgets the live QR when it is still l.
func (q *qrState) clearIf(l *liveQR) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.live == l {
		q.live = nil
	}
}

// mintQR creates the live QR from secretBytes random bytes (refused under 16), valid for ttl capped at MaxQRTTL
// (zero or negative means the cap). It removes the previous QR first; if that fails, it removes the new row and keeps the old QR live.
func (s *Service) mintQR(secretBytes int, ttl time.Duration, tmpl store.PairingCode) (MintedCode, error) {
	if secretBytes < minQRSecretBytes {
		return MintedCode{}, ErrQRSecretTooShort
	}
	if ttl <= 0 || ttl > MaxQRTTL {
		ttl = MaxQRTTL
	}
	secret, err := s.randomHex(secretBytes)
	if err != nil {
		return MintedCode{}, err
	}
	s.qr.mintMu.Lock()
	defer s.qr.mintMu.Unlock()
	now := s.o.Now()
	c := tmpl
	c.Hash, c.Expires = hashCode(secret), now.Add(ttl).Unix()
	if err := s.o.Store.AddPairingCode(c, now.Unix()); err != nil {
		return MintedCode{}, err
	}
	if old := s.qr.current(); old != nil {
		if _, err := s.o.Store.DeletePairingCode(old.storeHash); err != nil {
			_, rerr := s.o.Store.DeletePairingCode(c.Hash)
			return MintedCode{}, errors.Join(err, rerr)
		}
	}
	s.qr.set(&liveQR{digest: sha256.Sum256([]byte(secret)), storeHash: c.Hash, expires: now.Add(ttl)})
	return MintedCode{
		Code: secret, ExpiresInSeconds: int64(ttl / time.Second), ExpiresAt: time.Unix(c.Expires, 0),
		QR: QRPayload{Address: s.o.Address, TailscaleAddress: s.o.TailscaleAddress, CertFingerprint: s.o.Fingerprint, PairingCode: secret},
	}, nil
}

// InvalidateQR ends the live QR now and reports whether one was live. Only an admin may call it.
func (s *Service) InvalidateQR(by Actor) (bool, error) {
	if !by.Admin {
		return false, ErrForbidden
	}
	s.qr.mintMu.Lock()
	defer s.qr.mintMu.Unlock()
	l := s.qr.current()
	if l == nil {
		return false, nil
	}
	if _, err := s.o.Store.DeletePairingCode(l.storeHash); err != nil {
		return true, err // still tracked and live: the caller may try again
	}
	s.qr.clearIf(l)
	s.audit(ActionQRClosed, by.AuditName(), "", "QR secret closed by "+by.AuditName())
	return true, nil
}

// qrSpent drops the live QR after a device has paired with it.
func (s *Service) qrSpent(code string) {
	if !s.qr.spend(code, s.o.Now()) {
		return
	}
	s.auditAs(audit.ClassDevice, ActionQRSpent, "", "", "QR secret used")
}
