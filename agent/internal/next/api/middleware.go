package api

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"runtime/debug"
	"strconv"
	"strings"

	"github.com/ZaidQamhieh/rfe/agent/internal/localapi"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/authz"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/minclient"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// Header names and values the server sets or reads.
const (
	headerAuthorization = "Authorization"
	headerClientVersion = "X-RFE-Client-Version"
	headerClientAPI     = "X-RFE-Client-Api"
	headerCacheControl  = "Cache-Control"
	headerContentType   = "Content-Type"
	headerRetryAfter    = "Retry-After"
	headerNoSniff       = "X-Content-Type-Options"
	headerAllow         = "Allow"
	headerReferrer      = "Referrer-Policy"

	referrerValue = "no-referrer"

	cacheNoStore  = "no-store"
	contentJSON   = "application/json"
	noSniffValue  = "nosniff"
	msgNoRoute    = "no such route"
	msgBadMethod  = "method not allowed"
	msgPanicInner = "panic"
)

// Methods the router probes to tell a wrong method (405) from a wrong path (404).
var probeMethods = []string{
	http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete,
}

// call holds what authentication learned about a request, kept in its context.
type call struct {
	principal authz.Principal
	device    *store.Device // nil for the local owner
	policy    authz.Policy
	local     *localapi.Peer // set when the request came over the local socket
}

type callKey struct{}

// PrincipalFrom returns the authenticated caller stored in ctx, and false when there is none.
func PrincipalFrom(ctx context.Context) (authz.Principal, bool) {
	c, ok := ctx.Value(callKey{}).(*call)
	if !ok {
		return authz.Principal{}, false
	}
	return c.principal, true
}

// callOf returns the call recorded on r, or an error when r has none.
func callOf(r *http.Request) (*call, error) {
	c, ok := r.Context().Value(callKey{}).(*call)
	if !ok {
		return nil, errors.New("api: handler reached without an authenticated caller")
	}
	return c, nil
}

// statusWriter wraps a ResponseWriter and records the status sent and whether the response has started.
type statusWriter struct {
	http.ResponseWriter
	status int
}

// WriteHeader records the status and passes it on.
func (w *statusWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

// Write marks the response as started (status 200 when none was set).
func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(b)
}

// Unwrap returns the wrapped ResponseWriter.
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// ServeHTTP recovers panics, sets the common response headers, bounds the request body, answers unknown routes with the error body and passes other requests to the router.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	sw := &statusWriter{ResponseWriter: w}
	start := s.clock.Now()
	defer func() {
		if v := recover(); v != nil {
			if v == http.ErrAbortHandler {
				panic(v)
			}
			s.logf("api: %s %s: %s: %v\n%s", r.Method, r.Pattern, msgPanicInner, v, debug.Stack())
			if sw.status == 0 {
				s.writeError(sw, r, errors.New(msgPanicInner))
			}
		}
		s.logf("api: %s %s -> %d in %s", r.Method, r.Pattern, sw.status, s.clock.Now().Sub(start))
	}()
	h := sw.Header()
	h.Set(headerCacheControl, cacheNoStore)
	h.Set(headerNoSniff, noSniffValue)
	h.Set(headerReferrer, referrerValue)
	_, pattern := s.mux.Handler(r)
	if r.Body != nil && !ownsBodyLimit(pattern) { // a file-data route bounds its own body
		r.Body = http.MaxBytesReader(sw, r.Body, s.maxBody)
	}
	if pattern == "" {
		s.unmatched(sw, r)
		return
	}
	s.mux.ServeHTTP(sw, r)
}

// unmatched answers a request that no route matched: 405 with an Allow header when the path exists under another method, otherwise 404.
func (s *Server) unmatched(w http.ResponseWriter, r *http.Request) {
	var allowed []string
	for _, m := range probeMethods {
		probe := r.Clone(r.Context())
		probe.Method = m
		if _, p := s.mux.Handler(probe); p != "" {
			allowed = append(allowed, m)
		}
	}
	if len(allowed) == 0 {
		writeJSON(w, http.StatusNotFound, ErrorBody{Code: CodeNotFound, Message: msgNoRoute})
		return
	}
	w.Header().Set(headerAllow, strings.Join(allowed, ", "))
	writeJSON(w, http.StatusMethodNotAllowed, ErrorBody{Code: CodeBadRequest, Message: msgBadMethod})
}

// route wraps a handler for one route: it runs the guard, then the handler, and converts any error to a response.
func (s *Server) route(rt Route, h handlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, err := s.guard(rt, r)
		if err == nil {
			err = h(w, r.WithContext(ctx))
			if err == nil {
				s.publishAfter(rt, w)
			}
		}
		if err != nil {
			s.writeError(w, r, err)
		}
	})
}

// guard authenticates and authorizes a request for a route and returns a context that carries the caller. Public routes pass unchanged; others need a live device, an admin device for admin routes, and an allowed action.
func (s *Server) guard(rt Route, r *http.Request) (context.Context, error) {
	if peer, ok := localapi.PeerFrom(r.Context()); ok {
		return s.guardLocal(rt, r, peer)
	}
	if socketOnlyRoutes[routeKey(rt.Method, rt.Pattern)] {
		return nil, &apiError{kind: ErrNotFound, msg: msgNoRoute}
	}
	if err := s.checkAccountGate(rt); err != nil {
		return nil, err
	}
	if rt.Tier == TierPublic {
		return r.Context(), nil
	}
	dev, err := s.cfg.Pairing.Authenticate(pairing.BearerToken(r.Header.Get(headerAuthorization)))
	if err != nil {
		return nil, err
	}
	set := s.cfg.Policy.Get()
	c := &call{
		principal: pairing.PrincipalOf(dev),
		device:    dev,
		policy:    authz.Policy{ReadOnly: set.ReadOnly, Roots: set.Roots},
	}
	if err := s.checkClientAPI(rt, r); err != nil {
		return nil, err
	}
	if err := s.authorize(rt, r, c); err != nil {
		return nil, err
	}
	host := remoteHost(r)
	if err := s.cfg.Pairing.Touch(dev.ID, host, r.Header.Get(headerClientVersion)); err != nil {
		s.logf("api: record device use: %v", err) // a bookkeeping failure must not refuse the request
	}
	return context.WithValue(r.Context(), callKey{}, c), nil
}

// clientAPIExempt lists the routes that stay usable below the minimum client API version, such as device revoke.
var clientAPIExempt = map[string]bool{routeKey(del, "/devices/{id}"): true}

// checkClientAPI rejects an authenticated remote request whose X-RFE-Client-Api header is missing, not a whole number, or below the minimum, with 426 CLIENT_TOO_OLD. It does nothing while the minimum is the compiled-in floor.
func (s *Server) checkClientAPI(rt Route, r *http.Request) error {
	floor := minclient.Compiled
	if s.cfg.MinClient != nil {
		floor = s.cfg.MinClient()
	}
	if floor <= minclient.Compiled || clientAPIExempt[routeKey(rt.Method, rt.Pattern)] {
		return nil
	}
	client := 0 // a client that sends nothing counts as below any raised floor
	if v, err := strconv.Atoi(strings.TrimSpace(r.Header.Get(headerClientAPI))); err == nil && v > 0 {
		client = v
	}
	if minclient.Refusal(client, s.cfg.APIVersion, floor) != "client" {
		return nil
	}
	return &apiError{kind: ErrClientTooOld, msg: fmt.Sprintf(
		"this app is too old for this PC (it needs apiVersion %d or newer, this one sent %d): update the app", floor, client)}
}

// authorize refuses local-owner-only routes to other callers, requires an admin for admin routes, and checks the route's action against the global policy.
func (s *Server) authorize(rt Route, r *http.Request, c *call) error {
	if localOnlyRoutes[routeKey(rt.Method, rt.Pattern)] && !c.principal.LocalOwner {
		return &apiError{kind: ErrForbidden, msg: msgLocalOnly}
	}
	target := authz.Target{DeviceID: r.PathValue("id")}
	if rt.Tier == TierAdmin {
		if d := authz.Decide(c.principal, authz.ActionAdmin, target, c.policy); !d.Allowed {
			return d.Err
		}
	}
	if !rt.HandlerDecides() {
		if d := authz.Decide(c.principal, rt.Action, target, c.policy); !d.Allowed {
			return d.Err
		}
	}
	return nil
}

// remoteHost returns the caller's address without its port, the raw value when there is no port, or local:<user> for a local-socket caller. Forwarding headers are ignored.
func remoteHost(r *http.Request) string {
	if peer, ok := localapi.PeerFrom(r.Context()); ok {
		return peer.Actor()
	}
	if h, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return h
	}
	return r.RemoteAddr
}
