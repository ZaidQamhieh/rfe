package pairing

import (
	"crypto/ed25519"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

// The optional account-server role: the rules for changing its signing key and pin, the password re-check, the limits and the audit rows.

// Limits and fixed texts of the account-server routes.
const (
	maxAccountNameLen    = 64
	maxAssertionNonceLen = 256
	assertionIssueTTL    = 2 * time.Minute
	assertionIssueRate   = 30 // assertions one device may request per minute
	defaultServerName    = "account server"
)

// Errors of the account-server routes.
var (
	ErrAccountServerDisabled = &Error{"ACCOUNT_SERVER_DISABLED", http.StatusForbidden, "this agent is not an account server"}
	ErrPasswordNeeded        = &Error{"CAPABILITY_DENIED", http.StatusForbidden, "pinning an account server needs the owner password: send \"password\""}
	ErrNoOwnerAccount        = &Error{"CAPABILITY_DENIED", http.StatusForbidden, "this device has no owner account to confirm the password against"}
	ErrWrongPassword         = &Error{"INVALID_CREDENTIALS", http.StatusUnauthorized, "invalid password"}
	ErrAssertionRate         = &Error{"RATE_LIMITED", http.StatusTooManyRequests, "too many assertion requests, try again later"}
	errPasswordSession       = &Error{"FORBIDDEN", http.StatusForbidden, "a password-authenticated session is required"}
	errOwnKeyOnly            = &Error{"FORBIDDEN", http.StatusForbidden, "devicePublicKey must be the calling device's own key"}
	errAccountGone           = &Error{"FORBIDDEN", http.StatusForbidden, "the account no longer exists"}
)

// TrustedServer is the pinned account server.
type TrustedServer struct {
	Name           string
	PublicKey      string
	KeyFingerprint string
}

// AccountServerSettings is the role's state: Enabled and Name always, KeyFingerprint while the role is on.
type AccountServerSettings struct {
	Enabled        bool
	Name           string
	KeyFingerprint string
	Trusted        *TrustedServer
}

// AccountKey is the account server's public identity.
type AccountKey struct {
	Name, PublicKey, KeyFingerprint string
}

// ServerPin is the key to trust; KeyFingerprint is optional and must match when sent.
type ServerPin struct {
	Name, PublicKey, KeyFingerprint string
}

// AccountServerUpdate is the request to change the account server, with its caller.
type AccountServerUpdate struct {
	Enabled  *bool
	Name     *string
	Pin      *ServerPin
	Password string
	Caller   Caller
}

// Caller is the authenticated device behind an account-server call.
type Caller struct {
	DeviceID  string
	Label     string
	Username  string
	PublicKey string // base64 device key
	RemoteIP  string
	// LocalOwner marks the operating-system owner of this computer on the local socket. It has no account and
	// no device.
	LocalOwner bool
}

// auditName returns the actor text of an audit row: "local:<uid>" for the local owner, otherwise "device:<label>".
func (c Caller) auditName() string {
	return Actor{DeviceID: c.DeviceID, Name: c.Label}.AuditName()
}

// rateKey returns the rate-limit key of the caller: its device id, or "local:<uid>" for the local owner.
func (c Caller) rateKey() string {
	if c.DeviceID != "" {
		return c.DeviceID
	}
	return c.RemoteIP
}

// AssertionInput is the request to issue an assertion, with its caller.
type AssertionInput struct {
	Audience, DevicePublicKey, MemberNonce string
	Caller                                 Caller
}

// identity returns the role's state, and its public key while the role is on.
func (s *Service) identity() (on bool, name, pubB64, fp string, priv ed25519.PrivateKey, err error) {
	as, err := s.o.Store.AccountServer()
	if err != nil || !as.Enabled {
		return false, "", "", "", nil, err
	}
	priv, err = s.o.Store.AccountSigningKey()
	if err != nil {
		return false, "", "", "", nil, err
	}
	pub := priv.Public().(ed25519.PublicKey)
	name = as.Name
	if name == "" {
		name = s.o.AgentName
	}
	return true, name, base64.StdEncoding.EncodeToString(pub), security.KeyFingerprint(pub), priv, nil
}

// AccountServerSettings reads the role's state.
func (s *Service) AccountServerSettings() (AccountServerSettings, error) {
	on, name, _, fp, _, err := s.identity()
	if err != nil {
		return AccountServerSettings{}, err
	}
	as, err := s.o.Store.AccountServer()
	if err != nil {
		return AccountServerSettings{}, err
	}
	trusted, err := s.o.Store.TrustedAccountServer()
	if err != nil {
		return AccountServerSettings{}, err
	}
	out := AccountServerSettings{Enabled: as.Enabled, Name: as.Name}
	if on {
		out.Name, out.KeyFingerprint = name, fp
	}
	if trusted != nil {
		out.Trusted = &TrustedServer{Name: trusted.Name, PublicKey: trusted.PublicKey, KeyFingerprint: trusted.Fingerprint}
	}
	return out, nil
}

// AccountKey returns the public key, or an error while the role is off.
func (s *Service) AccountKey() (AccountKey, error) {
	on, name, pub, fp, _, err := s.identity()
	if err != nil {
		return AccountKey{}, err
	}
	if !on {
		return AccountKey{}, ErrAccountServerDisabled
	}
	return AccountKey{Name: name, PublicKey: pub, KeyFingerprint: fp}, nil
}

// validAccountLabel allows a display name of at most 64 characters without control characters.
func validAccountLabel(v string) bool {
	if len(v) > maxAccountNameLen || !utf8.ValidString(v) {
		return false
	}
	for _, r := range v {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

// requireOwnerPassword checks the password sent with a pin against the account the calling device signed in
// with, so a stolen session token alone cannot pin a key. The local owner on the socket pins without one. A wrong one counts toward the account's
// failed-login budget (the one POST /login uses); a spent budget answers RATE_LIMITED.
func (s *Service) requireOwnerPassword(c Caller, password string) error {
	if c.LocalOwner {
		return nil
	}
	if password == "" {
		return ErrPasswordNeeded
	}
	if c.Username == "" {
		return ErrNoOwnerAccount
	}
	ok, err := s.CheckAccountPassword(c.Username, password, c.RemoteIP)
	if err != nil {
		return err
	}
	if !ok {
		s.auditAs(audit.ClassAnonymous, audit.ActionLoginFailed, c.Username, "", "account server pin from "+c.RemoteIP)
		return ErrWrongPassword
	}
	return nil
}

// CheckAccountPassword reports whether password is the password of the account username, taking the same time for an unknown account.
// A wrong password counts against the (account, source) failure counter. A locked source or a busy gate returns ErrRateLimited without checking.
func (s *Service) CheckAccountPassword(username, password, remote string) (bool, error) {
	account := strings.ToLower(username)
	failKey, err := s.beginPasswordCheck(account, remote)
	if err != nil {
		return false, err
	}
	user, err := s.o.Store.UserByUsername(username)
	if err != nil {
		return false, err
	}
	ok := false
	switch {
	case user == nil:
		s.o.Passwords.Burn(password)
	case len(password) <= s.o.Passwords.MaxBytes:
		ok = s.o.Passwords.Verify(user.PasswordHash, password)
	}
	if !ok {
		s.accountFails.Allow(failKey)
	}
	return ok, nil
}

// UpdateAccountServer changes the role (on/off, name) and the pin. Everything is validated first; a pin also
// needs the owner's password again.
func (s *Service) UpdateAccountServer(u AccountServerUpdate) (AccountServerSettings, error) {
	if u.Enabled == nil && u.Name == nil && u.Pin == nil {
		return AccountServerSettings{}, badRequest("nothing to change: send enabled, name or trustedServer")
	}
	var newName string
	if u.Name != nil {
		newName = strings.TrimSpace(*u.Name)
		if !validAccountLabel(newName) {
			return AccountServerSettings{}, badRequest("name must be at most 64 characters without control characters")
		}
	}
	var pin ServerPin
	var pinFp string
	if u.Pin != nil {
		pin = *u.Pin
		raw, err := base64.StdEncoding.DecodeString(pin.PublicKey)
		if err != nil || len(raw) != ed25519.PublicKeySize {
			return AccountServerSettings{}, badRequest("trustedServer.publicKey must be a base64 Ed25519 public key")
		}
		pinFp = security.KeyFingerprint(ed25519.PublicKey(raw))
		if pin.KeyFingerprint != "" && subtle.ConstantTimeCompare([]byte(strings.ToLower(pin.KeyFingerprint)), []byte(pinFp)) != 1 {
			return AccountServerSettings{}, badRequest("trustedServer.keyFingerprint does not match publicKey")
		}
		pin.Name = strings.TrimSpace(pin.Name)
		if pin.Name == "" {
			pin.Name = defaultServerName
		}
		if !validAccountLabel(pin.Name) {
			return AccountServerSettings{}, badRequest("trustedServer.name must be at most 64 characters without control characters")
		}
		if err := s.requireOwnerPassword(u.Caller, u.Password); err != nil {
			return AccountServerSettings{}, err
		}
	}
	actor := u.Caller.auditName()
	if u.Enabled != nil || u.Name != nil {
		cur, err := s.o.Store.AccountServer()
		if err != nil {
			return AccountServerSettings{}, err
		}
		enabled, name := cur.Enabled, cur.Name
		if u.Enabled != nil {
			enabled = *u.Enabled
		}
		if u.Name != nil {
			name = newName
		}
		if err := s.o.Store.SetAccountServer(enabled, name); err != nil {
			return AccountServerSettings{}, err
		}
		state := "disabled"
		if enabled {
			state = "enabled"
		}
		s.audit(audit.ActionAccountServer, actor, "", "account server role "+state)
	}
	if u.Pin != nil {
		oldFp := "none"
		old, err := s.o.Store.TrustedAccountServer()
		if err != nil {
			return AccountServerSettings{}, err
		}
		if old != nil {
			oldFp = old.Fingerprint
		}
		if _, err := s.o.Store.SetTrustedAccountServer(pin.Name, pin.PublicKey); err != nil {
			return AccountServerSettings{}, err
		}
		s.audit(audit.ActionAccountServer, actor, pin.Name, "trusted account server key "+pinFp)
		s.audit(audit.ActionAccountServerPinChanged, actor, pin.Name, "old "+oldFp+" new "+pinFp)
	}
	return s.AccountServerSettings()
}

// UntrustAccountServer forgets the pinned server; nothing is pinned afterwards, also when nothing was.
func (s *Service) UntrustAccountServer(c Caller) error {
	trusted, err := s.o.Store.TrustedAccountServer()
	if err != nil {
		return err
	}
	if err := s.o.Store.RemoveTrustedAccountServer(); err != nil {
		return err
	}
	if trusted != nil {
		s.audit(audit.ActionAccountServer, c.auditName(), trusted.Name, "no longer trusting account server key "+trusted.Fingerprint)
	}
	return nil
}

// IssueAssertion signs a short login assertion for the account the calling (password-authenticated) device
// signed in with, bound to that device's own key and to the member agent named by Audience.
func (s *Service) IssueAssertion(in AssertionInput) (token string, exp int64, err error) {
	on, _, _, fp, priv, err := s.identity()
	if err != nil {
		return "", 0, err
	}
	if !on {
		return "", 0, ErrAccountServerDisabled
	}
	if !s.assertionLim.Allow(in.Caller.rateKey()) {
		return "", 0, ErrAssertionRate
	}
	aud := strings.ToLower(in.Audience)
	if raw, err := hex.DecodeString(aud); err != nil || len(raw) != 32 {
		return "", 0, badRequest("audience must be the member agent's certificate fingerprint (64 hex characters)")
	}
	reqKey, err := base64.StdEncoding.DecodeString(in.DevicePublicKey)
	if err != nil || len(reqKey) != ed25519.PublicKeySize {
		return "", 0, badRequest("devicePublicKey must be a base64 Ed25519 public key")
	}
	// Issues the assertion only for the key this device proved at login.
	own, derr := base64.StdEncoding.DecodeString(in.Caller.PublicKey)
	if derr != nil || len(own) != ed25519.PublicKeySize || subtle.ConstantTimeCompare(own, reqKey) != 1 {
		return "", 0, errOwnKeyOnly
	}
	if in.MemberNonce == "" || len(in.MemberNonce) > maxAssertionNonceLen {
		return "", 0, badRequest("memberNonce required")
	}
	if in.Caller.Username == "" {
		return "", 0, errPasswordSession
	}
	epoch, found, err := s.o.Store.AccountEpochFor(in.Caller.Username)
	if err != nil {
		return "", 0, err
	}
	if !found {
		return "", 0, errAccountGone
	}
	exp = s.o.Now().Add(assertionIssueTTL).Unix()
	token, err = security.SignAssertion(priv, security.AssertionClaims{
		Iss: fp, Sub: in.Caller.Username, Aud: aud, DevicePublicKey: in.DevicePublicKey,
		Nonce: in.MemberNonce, Exp: exp, Epoch: epoch,
	})
	if err != nil {
		return "", 0, err
	}
	// The audit row omits the assertion itself.
	s.auditAs(audit.ClassDevice, audit.ActionAccountServer, in.Caller.Username, "", "assertion issued for agent "+aud[:12])
	return token, exp, nil
}
