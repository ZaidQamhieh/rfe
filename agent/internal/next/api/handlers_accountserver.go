package api

import (
	"net/http"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
)

// AccountServerService is the set of account-server operations the handlers call.
type AccountServerService interface {
	AccountServerSettings() (pairing.AccountServerSettings, error)
	AccountKey() (pairing.AccountKey, error)
	UpdateAccountServer(u pairing.AccountServerUpdate) (pairing.AccountServerSettings, error)
	UntrustAccountServer(c pairing.Caller) error
	IssueAssertion(in pairing.AssertionInput) (token string, exp int64, err error)
}

// registerAccountServerHandlers registers the /accounts and /settings/account-server routes.
func registerAccountServerHandlers(s *Server, m map[string]handlerFunc) {
	m[routeKey(get, "/accounts/key")] = s.accountKey
	m[routeKey(post, "/accounts/assertion")] = s.accountAssertion
	m[routeKey(get, "/settings/account-server")] = s.accountServerGet
	m[routeKey(put, "/settings/account-server")] = s.accountServerPut
	m[routeKey(del, "/settings/account-server")] = s.accountServerDelete
}

// TrustedServerJSON is the pinned account server in the settings.
type TrustedServerJSON struct {
	Name           string `json:"name"`
	PublicKey      string `json:"publicKey"`
	KeyFingerprint string `json:"keyFingerprint"`
}

// AccountServerSettingsJSON is the response body of GET and PUT /settings/account-server.
type AccountServerSettingsJSON struct {
	Enabled        bool               `json:"enabled"`
	Name           string             `json:"name"`
	KeyFingerprint string             `json:"keyFingerprint,omitempty"`
	TrustedServer  *TrustedServerJSON `json:"trustedServer"`
}

// accountServerBody is the JSON of PUT /settings/account-server.
type accountServerBody struct {
	Enabled       *bool              `json:"enabled"`
	Name          *string            `json:"name"`
	TrustedServer *TrustedServerJSON `json:"trustedServer"`
	Password      string             `json:"password"`
}

// assertionBody is the JSON of POST /accounts/assertion.
type assertionBody struct {
	Audience        string `json:"audience"`
	DevicePublicKey string `json:"devicePublicKey"`
	MemberNonce     string `json:"memberNonce"`
}

func accountServerJSON(v pairing.AccountServerSettings) AccountServerSettingsJSON {
	out := AccountServerSettingsJSON{Enabled: v.Enabled, Name: v.Name, KeyFingerprint: v.KeyFingerprint}
	if v.Trusted != nil {
		out.TrustedServer = &TrustedServerJSON{Name: v.Trusted.Name, PublicKey: v.Trusted.PublicKey, KeyFingerprint: v.Trusted.KeyFingerprint}
	}
	return out
}

// accountCaller returns the authenticated device that made the request.
func accountCaller(r *http.Request) (pairing.Caller, error) {
	c, err := callOf(r)
	if err != nil {
		return pairing.Caller{}, err
	}
	out := pairing.Caller{RemoteIP: remoteHost(r)}
	if c.local != nil {
		out.Label = c.local.Actor() // audit actor "local:<uid>"; no device, no account, so no password is asked
		out.LocalOwner = true
	}
	if c.device != nil {
		out.DeviceID, out.Label, out.PublicKey = c.device.ID, c.device.Label, c.device.PublicKey
		out.Username = c.device.Username
		if out.Label == "" {
			out.Label = c.device.ID
		}
	}
	return out, nil
}

// accountKey answers the public GET /accounts/key.
func (s *Server) accountKey(w http.ResponseWriter, _ *http.Request) error {
	svc := s.cfg.Misc.AccountServer
	if svc == nil {
		return notYet
	}
	k, err := svc.AccountKey()
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"name": k.Name, "publicKey": k.PublicKey, "keyFingerprint": k.KeyFingerprint, "algorithm": "Ed25519",
	})
	return nil
}

// accountAssertion answers POST /accounts/assertion with a signed login assertion.
func (s *Server) accountAssertion(w http.ResponseWriter, r *http.Request) error {
	svc := s.cfg.Misc.AccountServer
	if svc == nil {
		return notYet
	}
	caller, err := accountCaller(r)
	if err != nil {
		return err
	}
	var b assertionBody
	if err := decodeJSON(r, &b); err != nil {
		return err
	}
	token, exp, err := svc.IssueAssertion(pairing.AssertionInput{
		Audience: b.Audience, DevicePublicKey: b.DevicePublicKey, MemberNonce: b.MemberNonce, Caller: caller,
	})
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"assertion": token, "exp": exp})
	return nil
}

// accountServerGet answers GET /settings/account-server.
func (s *Server) accountServerGet(w http.ResponseWriter, _ *http.Request) error {
	svc := s.cfg.Misc.AccountServer
	if svc == nil {
		return notYet
	}
	v, err := svc.AccountServerSettings()
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, accountServerJSON(v))
	return nil
}

// accountServerPut answers PUT /settings/account-server.
func (s *Server) accountServerPut(w http.ResponseWriter, r *http.Request) error {
	svc := s.cfg.Misc.AccountServer
	if svc == nil {
		return notYet
	}
	caller, err := accountCaller(r)
	if err != nil {
		return err
	}
	var b accountServerBody
	if err := decodeJSON(r, &b); err != nil {
		return err
	}
	u := pairing.AccountServerUpdate{Enabled: b.Enabled, Name: b.Name, Password: b.Password, Caller: caller}
	if b.TrustedServer != nil {
		u.Pin = &pairing.ServerPin{Name: b.TrustedServer.Name, PublicKey: b.TrustedServer.PublicKey, KeyFingerprint: b.TrustedServer.KeyFingerprint}
	}
	v, err := svc.UpdateAccountServer(u)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, accountServerJSON(v))
	return nil
}

// accountServerDelete answers DELETE /settings/account-server: forget the pinned server.
func (s *Server) accountServerDelete(w http.ResponseWriter, r *http.Request) error {
	svc := s.cfg.Misc.AccountServer
	if svc == nil {
		return notYet
	}
	caller, err := accountCaller(r)
	if err != nil {
		return err
	}
	if err := svc.UntrustAccountServer(caller); err != nil {
		return err
	}
	writeNoContent(w)
	return nil
}
