package pairing

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// QRPayload is the JSON the phone reads from the QR code: the address to
// connect to, the certificate fingerprint to pin and the one-time code.
type QRPayload struct {
	Address          string `json:"address"`
	TailscaleAddress string `json:"tailscaleAddress,omitempty"`
	CertFingerprint  string `json:"certFingerprint"`
	PairingCode      string `json:"pairingCode"`
	// Username is the suggested owner account name, empty for other codes.
	Username string `json:"username,omitempty"`
}

// MintedCode is a freshly minted one-time code; ExpiresInSeconds is the
// lifetime applied to it, in seconds.
type MintedCode struct {
	Code             string
	ExpiresInSeconds int64
	ExpiresAt        time.Time
	QR               QRPayload
}

// Mint makes a single-use code that pairs a device with browse-only access.
func (s *Service) Mint(ttl time.Duration) (MintedCode, error) {
	return s.mint(ttl, store.PairingCode{})
}

// MintOwner makes a single-use code that can also create the owner account.
func (s *Service) MintOwner(ttl time.Duration) (MintedCode, error) {
	return s.mint(ttl, store.PairingCode{CanRegister: true})
}

// RevokeCode deletes a stored, unspent code and reports whether it was there.
func (s *Service) RevokeCode(code string) (bool, error) {
	return s.o.Store.DeletePairingCode(hashCode(code))
}

// CodeLive reports whether code is stored, unspent and not yet expired.
func (s *Service) CodeLive(code string) bool {
	_, err := s.o.Store.PeekPairingCode(hashCode(code), s.unixNow())
	return err == nil
}

// MintGuest makes a single-use read-only code whose device is jailed to
// jailRoot; an empty jailRoot is refused.
func (s *Service) MintGuest(ttl time.Duration, jailRoot string) (MintedCode, error) {
	if jailRoot == "" {
		return MintedCode{}, badRequest("guest pairing codes require a jailRoot")
	}
	return s.mint(ttl, store.PairingCode{JailRoot: jailRoot, ReadOnly: true})
}

// clampTTL applies the default to a zero or negative TTL and the cap to a long one.
func clampTTL(ttl time.Duration) time.Duration {
	switch {
	case ttl <= 0:
		return DefaultCodeTTL
	case ttl > MaxCodeTTL:
		return MaxCodeTTL
	}
	return ttl
}

// randomCode draws CodeLength characters from the 32-letter alphabet, one
// masked random byte per character.
func (s *Service) randomCode() (string, error) {
	b, err := s.randomBytes(CodeLength)
	if err != nil {
		return "", err
	}
	mask := byte(len(CodeAlphabet) - 1)
	for i := range b {
		b[i] = CodeAlphabet[b[i]&mask]
	}
	return string(b), nil
}

// mint stores a new code, as a hash, with the given limits; a hash collision
// with a live code draws a new one.
func (s *Service) mint(ttl time.Duration, tmpl store.PairingCode) (MintedCode, error) {
	ttl = clampTTL(ttl)
	now := s.o.Now()
	for i := 0; i < maxCodeMintAttempts; i++ {
		code, err := s.randomCode()
		if err != nil {
			return MintedCode{}, err
		}
		c := tmpl
		c.Hash, c.Expires = hashCode(code), now.Add(ttl).Unix()
		err = s.o.Store.AddPairingCode(c, now.Unix())
		if errors.Is(err, store.ErrCodeExists) {
			continue
		}
		if err != nil {
			return MintedCode{}, err
		}
		return MintedCode{
			Code: code, ExpiresInSeconds: int64(ttl / time.Second), ExpiresAt: time.Unix(c.Expires, 0),
			QR: QRPayload{Address: s.o.Address, TailscaleAddress: s.o.TailscaleAddress, CertFingerprint: s.o.Fingerprint, PairingCode: code},
		}, nil
	}
	return MintedCode{}, errors.New("pairing: could not mint a unique code")
}

// GenerateRequest is the optional body of POST /pairing/generate.
type GenerateRequest struct {
	TTLSeconds int64  `json:"ttlSeconds"`
	Guest      bool   `json:"guest"`
	JailRoot   string `json:"jailRoot"`
}

// ParseGenerateRequest reads the optional body: an empty body gives the
// defaults, and a body that is too large or malformed is a BAD_REQUEST.
func ParseGenerateRequest(r io.Reader) (GenerateRequest, error) {
	var req GenerateRequest
	raw, err := io.ReadAll(io.LimitReader(r, MaxGenerateBodyBytes+1))
	if err != nil {
		return req, badRequest("could not read the request body")
	}
	if len(raw) > MaxGenerateBodyBytes {
		return req, badRequest("request body too large")
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return req, nil
	}
	if err := json.Unmarshal(raw, &req); err != nil {
		return GenerateRequest{}, badRequest("invalid request body")
	}
	return req, nil
}

// Generate mints a QR secret of 128 random bits for an admin caller, one live
// at a time and at most MaxQRTTL long. A guest request needs a validator and a
// valid non-empty jail root; otherwise it is a BAD_REQUEST and mints nothing.
func (s *Service) Generate(by Actor, req GenerateRequest, validateJail func(root string) (string, error)) (MintedCode, error) {
	if !by.Admin {
		return MintedCode{}, ErrForbidden
	}
	var ttl time.Duration
	if req.TTLSeconds > int64(MaxCodeTTL/time.Second) {
		ttl = MaxCodeTTL // clamp before multiplying: no overflow for any int64
	} else if req.TTLSeconds > 0 {
		ttl = time.Duration(req.TTLSeconds) * time.Second
	}
	if !req.Guest {
		minted, err := s.mintQR(QRSecretBytes, ttl, store.PairingCode{})
		if err == nil {
			s.auditMinted(by, minted, "QR code")
		}
		return minted, err
	}
	if validateJail == nil {
		return MintedCode{}, badRequest("guest pairing codes cannot be validated")
	}
	jail, err := validateJail(req.JailRoot)
	if err != nil {
		return MintedCode{}, badRequest(err.Error())
	}
	if jail == "" {
		return MintedCode{}, badRequest("guest pairing codes require a jailRoot")
	}
	minted, err := s.mintQR(QRSecretBytes, ttl, store.PairingCode{JailRoot: jail, ReadOnly: true})
	if err == nil {
		s.auditMinted(by, minted, "guest QR code")
	}
	return minted, err
}

// auditMinted writes the audit row for a minted code: who, the kind and its
// lifetime, never the code, the QR payload or a folder path.
func (s *Service) auditMinted(by Actor, m MintedCode, kind string) {
	s.audit(audit.ActionPairingCodeMinted, by.AuditName(), "", fmt.Sprintf("%s minted by %s, valid %d s", kind, by.AuditName(), m.ExpiresInSeconds))
}
