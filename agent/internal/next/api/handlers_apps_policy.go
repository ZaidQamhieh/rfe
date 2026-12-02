package api

import (
	"context"
	"net/http"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/apps"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/settings"
)

// AppsPolicyJSON is the body of the app allowlist routes.
type AppsPolicyJSON struct {
	Restricted bool     `json:"restricted"`
	Allowed    []string `json:"allowed"`
}

// appsPolicyPutBody is the JSON of PUT /apps/policy.
type appsPolicyPutBody struct {
	Restricted *bool     `json:"restricted"`
	Allowed    *[]string `json:"allowed"`
}

// appsContext returns the request context, lifting the app allowlist for the local owner.
// Every other caller is limited by the allowlist.
func (s *Server) appsContext(r *http.Request, c *call) context.Context {
	if c.principal.LocalOwner {
		return apps.WithUnrestricted(r.Context())
	}
	return r.Context()
}

func policyView(set settings.Settings) AppsPolicyJSON {
	allowed := set.AllowedApps
	if allowed == nil {
		allowed = []string{}
	}
	return AppsPolicyJSON{Restricted: set.AppsRestricted, Allowed: allowed}
}

// appsPolicyGet answers GET /apps/policy.
func (s *Server) appsPolicyGet(w http.ResponseWriter, _ *http.Request) error {
	if s.cfg.Misc.Settings == nil {
		return notYet
	}
	writeJSON(w, http.StatusOK, policyView(s.cfg.Misc.Settings.Get()))
	return nil
}

// appsPolicyPut answers PUT /apps/policy by replacing the app allowlist and auditing the change.
// Only the local owner may change it; every other caller, including over TCP, is refused.
func (s *Server) appsPolicyPut(w http.ResponseWriter, r *http.Request) error {
	svc := s.cfg.Misc.Settings
	if svc == nil {
		return notYet
	}
	c, err := callOf(r)
	if err != nil {
		return err
	}
	if !c.principal.LocalOwner {
		return &apiError{kind: ErrForbidden, msg: msgLocalOnly}
	}
	var body appsPolicyPutBody
	if err := decodeJSON(r, &body); err != nil {
		return err
	}
	if body.Allowed != nil {
		for _, id := range *body.Allowed {
			if !apps.ValidID(id) {
				return badRequest("an allowed app id is invalid")
			}
		}
	}
	updated, err := svc.Update(settings.Update{AppsRestricted: body.Restricted, AllowedApps: body.Allowed})
	if err != nil {
		return settingsError(err)
	}
	s.auditAdmin(c, audit.ActionAppsPolicyChanged, "apps", appsPolicyChanged(body))
	writeJSON(w, http.StatusOK, policyView(updated))
	return nil
}
