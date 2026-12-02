package api

import (
	"context"
	"net/http"
	"sort"
	"strings"

	"github.com/ZaidQamhieh/rfe/agent/internal/localapi"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/authz"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/system"
)

// FeatureLocalAPI is the /health feature that tells the local owner the agent serves the local socket. Other
// callers never see it.
const FeatureLocalAPI = "local-api"

const msgLocalOnly = "this action is only available on the computer the agent runs on"

// localPublicRoutes are the only routes without a credential that the local socket serves. Other routes that are
// public over HTTPS are refused on the socket.
var localPublicRoutes = map[string]bool{routeKey(get, "/health"): true}

// localOnlyRoutes are the admin routes that only the local owner may use:
// approving or rejecting a pairing, listing pending requests and minting a
// pairing code.
var localOnlyRoutes = map[string]bool{
	routeKey(post, "/pairing/generate"):           true,
	routeKey(get, "/pair/requests"):               true,
	routeKey(post, "/pair/requests/{id}/approve"): true,
	routeKey(post, "/pair/requests/{id}/reject"):  true,
	routeKey(post, "/pair/requests/approve-code"): true,
	routeKey(del, "/pair/locks"):                  true,
	routeKey(del, "/pairing/qr"):                  true,
	routeKey(get, "/system/backups"):              true, // the snapshot folder and launcher state are the owner's
	routeKey(post, "/system/backups"):             true,
	// The account-server role and its trusted key are switched only at this
	// computer. A remote admin device must not be able to turn remote login on or
	// change the pin.
	routeKey(put, "/settings/account-server"): true,
	routeKey(del, "/settings/account-server"): true,
}

// socketOnlyRoutes exist only on the local socket; over HTTPS they answer 404
// before any credential is read.
var socketOnlyRoutes = map[string]bool{
	routeKey(post, "/system/update/check"): true,
	routeKey(post, "/system/update/stage"): true,
	routeKey(post, "/system/update/apply"): true,
}

// guardLocal checks a request that arrived on the local socket. The caller is
// the agent's own OS user, the local-owner principal, and any bearer token is
// ignored. The route's tier and action are still decided, so read-only mode and
// the roots apply. A route without a credential is served only when it is public
// on the local socket.
func (s *Server) guardLocal(rt Route, r *http.Request, peer localapi.Peer) (context.Context, error) {
	if rt.Tier == TierPublic {
		if !localPublicRoutes[routeKey(rt.Method, rt.Pattern)] {
			return nil, &apiError{kind: ErrNotFound, msg: msgNoRoute}
		}
		return r.Context(), nil
	}
	set := s.cfg.Policy.Get()
	c := &call{
		principal: authz.NewLocalOwner(peer.User),
		policy:    authz.Policy{ReadOnly: set.ReadOnly, Roots: set.Roots},
		local:     &peer,
	}
	if err := s.authorize(rt, r, c); err != nil {
		return nil, err
	}
	return context.WithValue(r.Context(), callKey{}, c), nil
}

// actor is who the call is for the pairing and device services: the local owner (admin, audited as local:<user>) or
// the calling device.
func (c *call) actor() pairing.Actor {
	if c.local != nil {
		return pairing.Actor{Name: c.local.Actor(), Admin: true}
	}
	return pairing.ActorOf(c.device)
}

// healthView is the /health answer. A local caller gets the full detail without a token and with the local-api
// feature added; any other caller gets what their token earns.
func (s *Server) healthView(r *http.Request, tokenAuthenticated bool) system.Health {
	if _, local := localapi.PeerFrom(r.Context()); !local {
		return s.cfg.System.Health(tokenAuthenticated)
	}
	h := s.cfg.System.Health(true)
	if h.HealthDetail != nil {
		h.Features = append(h.Features, FeatureLocalAPI)
		sort.Strings(h.Features)
	}
	return h
}

// auditAdmin records one admin write under the caller's actor name (the device label, or local:<user> on the
// socket). The detail names what changed, never a value that could be a secret.
func (s *Server) auditAdmin(c *call, action, target, detail string) {
	s.recordAudit([]audit.Event{{Action: action, Actor: actorName(c), Target: target, Detail: detail}})
}

// onOff is the audit text of a switch.
func onOff(v bool) string {
	if v {
		return "on"
	}
	return "off"
}

// bandwidthChanged names the limits a PUT /settings/bandwidth set.
func bandwidthChanged(b bandwidthPutBody) string {
	var names []string
	if b.MaxUploadBytesPerSec != nil {
		names = append(names, "maxUploadBytesPerSec")
	}
	if b.MaxDownloadBytesPerSec != nil {
		names = append(names, "maxDownloadBytesPerSec")
	}
	return strings.Join(names, ",")
}

// appsPolicyChanged names the parts of the app allowlist a PUT /apps/policy set (never the app ids).
func appsPolicyChanged(b appsPolicyPutBody) string {
	var names []string
	if b.Restricted != nil {
		names = append(names, "restricted")
	}
	if b.Allowed != nil {
		names = append(names, "allowed")
	}
	return strings.Join(names, ",")
}

// auditSettingsChanged records a PATCH /settings by the names of the fields it set; an account option also
// names the value it was set to.
func (s *Server) auditSettingsChanged(c *call, b settingsPatchBody) {
	var names []string
	for name, set := range map[string]bool{
		"readOnly": b.ReadOnly != nil, "roots": b.Roots != nil, "agentName": b.AgentName != nil,
		"allowSharing": b.AllowSharing != nil, "photoBackupRoot": b.PhotoBackupRoot != nil,
	} {
		if set {
			names = append(names, name)
		}
	}
	for name, v := range map[string]*bool{"addCentral": b.AddCentral, "hostCentral": b.HostCentral} {
		if v != nil {
			names = append(names, name+"="+onOff(*v))
		}
	}
	sort.Strings(names)
	s.auditAdmin(c, audit.ActionSettingsChanged, "settings", strings.Join(names, ","))
}
