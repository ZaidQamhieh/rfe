package pairing

import (
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// PairInput is a pairing by one-time code.
type PairInput struct {
	Code      string
	Label     string
	DeviceID  string // the phone's hardware-stable client id; may be empty
	PublicKey string
	Nonce     string
	Signature string
	RemoteIP  string
}

// proof is the device-identity proof carried by the input.
func (in PairInput) proof() Proof {
	return Proof{DeviceID: in.DeviceID, PublicKey: in.PublicKey, Nonce: in.Nonce, Signature: in.Signature}
}

// replacedNote is the audit detail added when a pairing took over an existing
// device row, which then starts again from browse-only.
const replacedNote = "; replaced an existing device (access reset to browse-only)"

// PairWithCode pairs a device with a one-time code, spending the code and writing the device and its limits in one transaction.
// The new device is browse-only.
func (s *Service) PairWithCode(in PairInput) (PairResult, error) {
	if err := s.refuseLocked(in.RemoteIP); err != nil {
		return PairResult{}, err
	}
	if err := s.verifyProof(in.proof(), rePinOnKeyChange); err != nil {
		return PairResult{}, err
	}
	if in.Code == "" || len(in.Code) > maxCodeInputBytes {
		return PairResult{}, ErrInvalidCode
	}
	tk, err := s.beginGuess(in.RemoteIP, in.Code)
	if err != nil {
		return PairResult{}, err
	}
	defer tk.release()
	// Refuses an owner code here.
	if peek, perr := s.o.Store.PeekPairingCode(hashCode(in.Code), s.unixNow()); perr == nil && peek.CanRegister {
		return PairResult{}, ErrOwnerCodeNeedsAccount
	}
	id, token, err := s.newCredentials()
	if err != nil {
		return PairResult{}, err
	}
	label := sanitizeLabel(in.Label)
	_, saved, err := s.o.Store.PairWithCode(hashCode(in.Code), store.DeviceSpec{
		ID: id, ClientID: in.DeviceID, Label: label, TokenHash: store.HashToken(token),
		PublicKey: in.PublicKey, Origin: store.OriginCode, Now: s.unixNow(),
	})
	if errors.Is(err, store.ErrCodeInvalid) {
		tk.wrong()
		return PairResult{}, ErrInvalidCode
	}
	if err != nil {
		return PairResult{}, err
	}
	tk.right(in.Code)
	detail := "from " + in.RemoteIP
	if saved.Replaced {
		detail += replacedNote
	}
	s.auditAs(audit.ClassDevice, audit.ActionPair, label, saved.ID, detail)
	return s.result(saved.ID, token), nil
}

// RegisterInput is the creation of the owner account together with its first
// device, authorised by an owner code.
type RegisterInput struct {
	Code      string
	Username  string
	Password  string
	Label     string
	DeviceID  string
	PublicKey string
	Nonce     string
	Signature string
	RemoteIP  string
}

// Register creates the account and the registering device with an owner code, in one transaction.
// Cheap checks run first, and an ordinary code is refused before it is spent. The device bypasses the file grants.
func (s *Service) Register(in RegisterInput) (PairResult, error) {
	if err := s.refuseLocked(in.RemoteIP); err != nil {
		return PairResult{}, err
	}
	if in.Username == "" || len(in.Username) > maxUsernameBytes ||
		utf8.RuneCountInString(in.Password) < MinPasswordRunes || len(in.Password) > s.o.Passwords.MaxBytes {
		return PairResult{}, badRequest(fmt.Sprintf("username required and password must be %d characters to %d bytes", MinPasswordRunes, s.o.Passwords.MaxBytes))
	}
	has, err := s.o.Store.HasAnyUser()
	if err != nil {
		return PairResult{}, err
	}
	if has {
		return PairResult{}, ErrAccountExists
	}
	if err := s.verifyProof(Proof{DeviceID: in.DeviceID, PublicKey: in.PublicKey, Nonce: in.Nonce, Signature: in.Signature}, rePinOnKeyChange); err != nil {
		return PairResult{}, err
	}
	if in.Code == "" || len(in.Code) > maxCodeInputBytes {
		return PairResult{}, ErrInvalidCode
	}
	tk, err := s.beginGuess(in.RemoteIP, in.Code)
	if err != nil {
		return PairResult{}, err
	}
	defer tk.release()
	codeHash := hashCode(in.Code)
	// Peeks at the code before any password hash.
	peek, err := s.o.Store.PeekPairingCode(codeHash, s.unixNow())
	if errors.Is(err, store.ErrCodeInvalid) {
		tk.wrong()
		return PairResult{}, ErrInvalidCode
	}
	if err != nil {
		return PairResult{}, err
	}
	if !peek.CanRegister {
		return PairResult{}, ErrCodeCannotRegister
	}
	hash, err := s.o.Passwords.Hash(in.Password)
	if err != nil {
		return PairResult{}, err
	}
	id, token, err := s.newCredentials()
	if err != nil {
		return PairResult{}, err
	}
	label := sanitizeLabel(in.Label)
	saved, err := s.o.Store.RegisterWithCode(codeHash, store.DeviceSpec{
		ID: id, ClientID: in.DeviceID, Label: label, TokenHash: store.HashToken(token),
		PublicKey: in.PublicKey, Origin: store.OriginRegister, Now: s.unixNow(),
	}, store.User{Username: in.Username, PasswordHash: hash})
	switch {
	case errors.Is(err, store.ErrCodeInvalid):
		tk.wrong()
		return PairResult{}, ErrInvalidCode
	case errors.Is(err, store.ErrCodeCannotRegister):
		return PairResult{}, ErrCodeCannotRegister
	case errors.Is(err, store.ErrAccountExists):
		return PairResult{}, ErrAccountExists
	case errors.Is(err, store.ErrUsernameTaken):
		return PairResult{}, ErrUsernameTaken
	case err != nil:
		return PairResult{}, err
	}
	tk.right(in.Code)
	s.auditAs(audit.ClassDevice, audit.ActionRegister, in.Username, label, "from "+in.RemoteIP)
	return s.result(saved.ID, token), nil
}

// LoginInput is a sign-in with the account password.
type LoginInput struct {
	Username  string
	Password  string
	Label     string
	DeviceID  string
	PublicKey string
	Nonce     string
	Signature string
	RemoteIP  string
}

// Login signs in with the account password and returns a device token for an account device. It is rate limited per source and per account, and a missing account and a wrong password take the same time and give the same answer. A changed key under a known device id is refused.
func (s *Service) Login(in LoginInput) (PairResult, error) {
	if !s.loginLim.Allow(sourceKey(in.RemoteIP)) {
		return PairResult{}, ErrRateLimited
	}
	if in.Username == "" || in.Password == "" || len(in.Username) > maxUsernameBytes {
		if in.Username != "" {
			// Records the attempt as a failed sign-in.
			s.auditAs(audit.ClassAnonymous, audit.ActionLoginFailed, in.Username, "", "from "+in.RemoteIP)
		}
		return PairResult{}, badRequest("username and password required")
	}
	account := strings.ToLower(in.Username)
	failKey, err := s.beginPasswordCheck(account, in.RemoteIP)
	if err != nil {
		return PairResult{}, err
	}
	user, err := s.o.Store.UserByUsername(in.Username)
	if err != nil {
		return PairResult{}, err
	}
	ok := false
	switch {
	case user == nil:
		s.o.Passwords.Burn(in.Password)
	case len(in.Password) <= s.o.Passwords.MaxBytes:
		ok = s.o.Passwords.Verify(user.PasswordHash, in.Password)
	}
	if !ok {
		s.accountFails.Allow(failKey)
		s.auditAs(audit.ClassAnonymous, audit.ActionLoginFailed, in.Username, "", "from "+in.RemoteIP)
		return PairResult{}, ErrInvalidCredentials
	}
	if err := s.verifyProof(Proof{DeviceID: in.DeviceID, PublicKey: in.PublicKey, Nonce: in.Nonce, Signature: in.Signature}, rejectOnKeyChange); err != nil {
		return PairResult{}, err
	}
	id, token, err := s.newCredentials()
	if err != nil {
		return PairResult{}, err
	}
	label := sanitizeLabel(in.Label)
	saved, err := s.o.Store.LoginDevice(store.DeviceSpec{
		ID: id, ClientID: in.DeviceID, Label: label, TokenHash: store.HashToken(token),
		PublicKey: in.PublicKey, Origin: store.OriginLogin, Username: user.Username, Now: s.unixNow(),
	}, user.PasswordHash)
	if errors.Is(err, store.ErrLoginAccountChanged) {
		s.auditAs(audit.ClassAnonymous, audit.ActionLoginFailed, in.Username, label, "account changed during login")
		return PairResult{}, ErrInvalidCredentials
	}
	if err != nil {
		return PairResult{}, err
	}
	s.auditAs(audit.ClassDevice, audit.ActionLogin, in.Username, label, "from "+in.RemoteIP)
	return s.result(saved.ID, token), nil
}
