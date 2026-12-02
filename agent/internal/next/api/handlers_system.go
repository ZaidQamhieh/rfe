package api

import (
	"net/http"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/system"
)

// healthAnswer is the liveness answer plus the accountsOn flag, which every caller sees.
type healthAnswer struct {
	system.Health
	AccountsOn bool `json:"accountsOn"`
}

// health answers the liveness probe. Anyone gets {"status":"ok"}; the identity,
// version, addresses and read-only flag are added only when the request carries
// a valid, non-revoked device token, so an unpaired caller learns nothing else.
func (s *Server) health(w http.ResponseWriter, r *http.Request) error {
	authenticated := false
	if token := pairing.BearerToken(r.Header.Get(headerAuthorization)); token != "" {
		_, err := s.cfg.Pairing.Authenticate(token)
		authenticated = err == nil // a bad token is treated as no token, not as an error
	}
	writeJSON(w, http.StatusOK, healthAnswer{Health: s.healthView(r, authenticated), AccountsOn: s.accountOptionOn()})
	return nil
}

// status answers the authenticated self-report (version, uptime, disk, addresses).
func (s *Server) status(w http.ResponseWriter, _ *http.Request) error {
	st, err := s.cfg.System.Status()
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, st)
	return nil
}

// metrics answers the admin-only live host readings.
func (s *Server) metrics(w http.ResponseWriter, _ *http.Request) error {
	writeJSON(w, http.StatusOK, s.cfg.System.Metrics())
	return nil
}
