// Package api defines the route table that drives authentication and authorization, and the mapping from domain errors to HTTP status and error codes.
package api

import (
	"net/http"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/authz"
)

// PathPrefix is the URL prefix that every route sits under.
const PathPrefix = "/v1"

// Tier says what a route demands before its handler runs.
type Tier int

const (
	// TierPublic needs no credential.
	TierPublic Tier = iota
	// TierDevice needs a valid, non-revoked device token and the route's Action.
	TierDevice
	// TierAdmin needs an admin device (one that signed in with the account password).
	TierAdmin
)

// String returns the tier's name.
func (t Tier) String() string {
	switch t {
	case TierPublic:
		return "public"
	case TierDevice:
		return "device"
	case TierAdmin:
		return "admin"
	}
	return "tier(?)"
}

// Route is one entry of the route table.
type Route struct {
	Method  string // upper-case HTTP method
	Pattern string // path relative to PathPrefix, {name} for parameters
	Tier    Tier
	// Action is the action the route requires before its handler runs.
	Action authz.Action
}

// Writes reports whether the route changes files, so read-only mode refuses it.
func (r Route) Writes() bool { return r.Action.Writes() }

// handlerDecidesRoutes lists the routes whose handler makes the authorization decision itself.
var handlerDecidesRoutes = map[string]bool{
	routeKey(http.MethodPost, "/apps/{id}/launch"):                     true, // a refused launch is audited
	routeKey(http.MethodPost, "/apps/{id}/processes/{processId}/kill"): true, // so is a refused kill
	routeKey(http.MethodPost, "/apps/{id}/kill"):                       true, // and a refused kill-all
}

// HandlerDecides reports whether the route's handler makes the authorization decision.
func (r Route) HandlerDecides() bool { return handlerDecidesRoutes[routeKey(r.Method, r.Pattern)] }

// FullPattern is the pattern with PathPrefix, as the router registers it.
func (r Route) FullPattern() string { return PathPrefix + r.Pattern }

// shorthand for the table below.
const (
	get    = http.MethodGet
	post   = http.MethodPost
	put    = http.MethodPut
	patch  = http.MethodPatch
	del    = http.MethodDelete
	none   = authz.ActionNone
	public = TierPublic
	device = TierDevice
	admin  = TierAdmin
)

// Routes lists every route in registration order.
var Routes = []Route{
	// Routes reachable without a token.
	{get, "/health", public, none},
	{post, "/auth/challenge", public, none},
	{post, "/auth/logout", public, none},
	{post, "/pair", public, none},
	{post, "/pair/request", public, none},
	{post, "/pair/request/{id}/reveal", public, none},
	{get, "/pair/request/{id}", public, none},
	{post, "/register", public, none},
	{post, "/login", public, none},
	{get, "/share/{token}", public, none},
	// Account server routes, answered with 501 Not Implemented.
	{get, "/accounts/key", public, none},
	{post, "/accounts/assertion", admin, authz.ActionAdmin},
	{get, "/settings/account-server", admin, authz.ActionAdmin},
	{put, "/settings/account-server", admin, authz.ActionAdmin},
	{del, "/settings/account-server", admin, authz.ActionAdmin},
	// Push channel, answered with 501 Not Implemented.
	{get, "/events", device, authz.ActionBrowse},

	// Authenticated, requires no grants.
	{get, "/status", device, none},
	{get, "/transfers/list", device, none},
	{del, "/transfers/{id}", device, none}, // owner or admin, decided on the record

	// App catalog and launch.
	{get, "/apps", device, authz.ActionViewApps},
	{get, "/apps/policy", admin, authz.ActionAdmin},
	{put, "/apps/policy", admin, authz.ActionAdmin},
	{post, "/apps/{id}/launch", device, authz.ActionLaunchApps},
	{get, "/apps/{id}/icon", device, authz.ActionViewApps},
	// Stopping a running app process: view and launch grants, refused when read-only.
	{post, "/apps/{id}/processes/{processId}/kill", device, authz.ActionKillApps},
	{post, "/apps/{id}/kill", device, authz.ActionKillApps}, // every listed process of the app

	// Admin-only control plane.
	{get, "/metrics", admin, authz.ActionAdmin},
	{get, "/users", admin, authz.ActionAdmin},
	{post, "/users", admin, authz.ActionAdmin},
	{del, "/users/{username}", admin, authz.ActionAdmin},
	{get, "/logs", admin, authz.ActionAdmin},
	{get, "/audit", admin, authz.ActionAdmin},
	{get, "/system/backups", admin, authz.ActionAdmin},
	{post, "/system/backups", admin, authz.ActionAdmin},
	// Host update, served on the local socket only; over HTTPS these routes answer 404.
	{post, "/system/update/check", admin, authz.ActionAdmin},
	{post, "/system/update/stage", admin, authz.ActionAdmin},
	{post, "/system/update/apply", admin, authz.ActionAdmin},
	{post, "/agent/restart", admin, authz.ActionAdmin},

	// Settings and device management. GET /settings and GET /devices answer a reduced view to a non-admin, so they stay on the device tier.
	{get, "/settings", device, none},
	{patch, "/settings", admin, authz.ActionAdmin},
	{get, "/settings/bandwidth", admin, authz.ActionAdmin},
	{put, "/settings/bandwidth", admin, authz.ActionAdmin},
	{get, "/devices", device, none},
	{patch, "/devices/{id}", admin, authz.ActionAdmin},
	{del, "/devices/{id}", device, authz.ActionSelfOrAdmin}, // settings_handlers.go:329,347
	{post, "/wol", device, authz.ActionWakeOnLAN},
	{post, "/pairing/generate", admin, authz.ActionAdmin},
	{del, "/pairing/qr", admin, authz.ActionAdmin},
	{del, "/pair/locks", admin, authz.ActionAdmin},
	{post, "/pair/requests/approve-code", admin, authz.ActionAdmin},
	{get, "/pair/requests", admin, authz.ActionAdmin},
	{post, "/pair/requests/{id}/approve", admin, authz.ActionAdmin},
	{post, "/pair/requests/{id}/reject", admin, authz.ActionAdmin},

	// Share links. Listing and revoking are scoped to the caller inside the handler.
	{post, "/share/mint", device, authz.ActionMintShare},
	{del, "/share/{tokenHash}", device, none},
	{get, "/share", device, none},

	// Browse reads outside /fs.
	{get, "/system/drives", device, authz.ActionBrowse},
	{get, "/search", device, authz.ActionBrowse},
	{get, "/thumb", device, authz.ActionDownload},

	// In-app updater, requires no grant.
	{get, "/app/latest", device, none},
	{get, "/app/download", device, none},

	// Filesystem.
	{get, "/fs", device, authz.ActionBrowse},
	{del, "/fs", device, authz.ActionDelete},
	{post, "/fs/folder", device, authz.ActionModify},
	{post, "/fs/file", device, authz.ActionModify},
	{patch, "/fs/rename", device, authz.ActionModify},
	{post, "/fs/copy", device, authz.ActionModify}, // overwrite also needs ActionCopyOverwrite
	{post, "/fs/move", device, authz.ActionMove},
	{post, "/fs/compress", device, authz.ActionModify},
	{post, "/fs/extract", device, authz.ActionModify},
	{get, "/fs/meta", device, authz.ActionBrowse},
	{get, "/fs/media-info", device, authz.ActionBrowse},
	{get, "/fs/checksum", device, authz.ActionDownload},
	{post, "/fs/chmod", device, authz.ActionModify},
	{get, "/fs/archive", device, authz.ActionBrowse},
	{post, "/fs/checksums", device, authz.ActionDownload},
	{get, "/fs/recent", device, authz.ActionBrowse},
	{get, "/fs/usage", device, authz.ActionBrowse},

	// Trash.
	{get, "/trash", device, authz.ActionBrowse},
	{post, "/trash/restore", device, authz.ActionModify},
	{del, "/trash", device, authz.ActionDelete},

	// Whole-file content. A write replaces the file and needs modify.
	{get, "/content", device, authz.ActionDownload},
	{put, "/content", device, authz.ActionModify},

	// Transcoded HLS video.
	{get, "/stream", device, authz.ActionDownload},

	// Resumable uploads. Status is open to the caller and narrowed to the session's owner in the handler; the rest need upload and are refused under read-only. An overwrite session also needs ActionUploadOverwrite.
	{get, "/transfers/{id}", device, none},
	{post, "/transfers", device, authz.ActionUpload},
	{put, "/transfers/{id}/chunks/{n}", device, authz.ActionUpload},
	{post, "/transfers/{id}/complete", device, authz.ActionUpload},
}
