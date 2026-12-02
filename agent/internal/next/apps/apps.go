// Package apps lists the host's installed apps and launches them for authorized callers.
// Clients name an app only by an opaque id. Only the fixed launcher programs of the host platform run, with arguments the service builds itself, and no response or error text contains a host path.
package apps

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/authz"
)

// Platform names the catalog reports.
const (
	PlatformLinux   = "linux"
	PlatformWindows = "windows"
	PlatformDarwin  = "darwin"
)

// Id shape: a prefix and a SHA-256 in lower-case hex.
const (
	idPrefix    = "app_"
	idHexDigits = 64
)

// Limits for the per-device request budgets.
const (
	DefaultCatalogAttempts = 120 // catalog reads per device per window
	DefaultCatalogWindow   = time.Minute
	DefaultLaunchAttempts  = 15 // launch attempts per device per window
	DefaultLaunchWindow    = time.Minute
	DefaultKillAttempts    = 30 // process kill attempts per device per window
	DefaultKillWindow      = time.Minute
	// DefaultLimiterDevices bounds how many devices each limiter tracks.
	DefaultLimiterDevices = 4096
	// DefaultLaunchTimeout bounds the native launcher call.
	DefaultLaunchTimeout = 10 * time.Second
	// MaxDisplayBytes cuts a display name to this many bytes.
	MaxDisplayBytes = 240
	// maxIconNameLen bounds a theme icon name.
	maxIconNameLen = 80
)

// Denial codes for a missing view or launch grant.
const (
	CodeViewDenied   = authz.CodeCapabilityDenied
	CodeLaunchDenied = authz.CodeCapabilityDenied
	// CodeAppNotAllowed: the app is not on the allowlist for remote devices.
	CodeAppNotAllowed = "APP_NOT_ALLOWED"

	LegacyCodeViewForbidden   = "APP_VIEW_FORBIDDEN"
	LegacyCodeLaunchForbidden = "APP_LAUNCH_FORBIDDEN"
)

// Other error codes.
const (
	CodeCatalogRateLimited = "APP_CATALOG_RATE_LIMITED"
	CodeLaunchRateLimited  = "APP_LAUNCH_RATE_LIMITED"
	CodeCatalogUnsupported = "APP_CATALOG_UNSUPPORTED"
	CodeLaunchUnavailable  = "APP_LAUNCH_UNAVAILABLE"
	CodeBadAppID           = "BAD_APP_ID"
	CodeNotFound           = "APP_NOT_FOUND"
	CodeNotLaunchable      = "APP_NOT_LAUNCHABLE"
	CodeLaunchBusy         = "APP_LAUNCH_BUSY"
	CodeNoSession          = "NO_INTERACTIVE_SESSION"
	CodeLaunchFailed       = "APP_LAUNCH_FAILED"
	CodeBadProcessID       = "BAD_PROCESS_ID"
	CodeKillRateLimited    = "APP_KILL_RATE_LIMITED"
	CodeKillFailed         = "APP_KILL_FAILED"
)

// Audit outcome labels written into the detail of an app_launch entry.
const (
	outcomeStarted       = "started"
	outcomeDenied        = "permission_denied"
	outcomeInvalidID     = "invalid_id"
	outcomeRateLimited   = "rate_limited"
	outcomeUnsupported   = "unsupported_platform"
	outcomeUnavailable   = "launcher_unavailable"
	outcomeCatalogError  = "catalog_error"
	outcomeNotFound      = "not_found"
	outcomeNotAllowed    = "not_allowed"
	outcomeNotLaunchable = "not_launchable"
	outcomeBusy          = "busy"
	outcomeNoSession     = "no_interactive_session"
	outcomeFailed        = "launch_failed"

	// Outcomes of a process kill, recorded on the same app_launch audit action.
	outcomeKillDenied      = "kill_denied"
	outcomeKillInvalidID   = "kill_invalid_id"
	outcomeKillRateLimited = "kill_rate_limited"
	outcomeKillUnavailable = "kill_not_available"
	outcomeKillTerminated  = "kill_terminated"
	outcomeKillKilled      = "kill_killed"
	outcomeKillFailed      = "kill_failed"

	// Prefix and digest label of the audit target for a malformed id.
	invalidIDPrefix = "invalid_"
	invalidIDDigest = 8
)

// Error is a failure with a Code, an HTTP Status and a fixed Message that holds no host data. Cause, when set, is reachable with errors.Is and errors.As but is never shown to a client.
type Error struct {
	Code    string
	Status  int
	Message string
	Cause   error
	// RetryAfter, when positive, is how long the caller should wait before trying again.
	RetryAfter time.Duration
}

// Error returns the client-safe message.
func (e *Error) Error() string { return e.Message }

// Is reports whether target is an *Error with the same code.
func (e *Error) Is(target error) bool {
	t, ok := target.(*Error)
	return ok && t != nil && t.Code == e.Code
}

// withRetry returns a copy of base that tells the caller to wait d.
func withRetry(base *Error, d time.Duration) *Error {
	e := *base
	e.RetryAfter = d
	return &e
}

// launchBusyRetry is the wait advised when another launch is in progress.
const launchBusyRetry = 2 * time.Second

// Unwrap returns the underlying cause, or nil.
func (e *Error) Unwrap() error { return e.Cause }

// Errors the service returns (each has a fixed message).
var (
	ErrCatalogRateLimited  = &Error{Code: CodeCatalogRateLimited, Status: http.StatusTooManyRequests, Message: "too many app catalog requests; try again shortly"}
	ErrLaunchRateLimited   = &Error{Code: CodeLaunchRateLimited, Status: http.StatusTooManyRequests, Message: "too many app launch attempts; try again shortly"}
	ErrCatalogUnsupported  = &Error{Code: CodeCatalogUnsupported, Status: http.StatusNotImplemented, Message: "app catalog is not supported on this host platform"}
	ErrCatalogUnavailable  = &Error{Code: CodeLaunchUnavailable, Status: http.StatusServiceUnavailable, Message: "the host app catalog provider is unavailable"}
	ErrBadAppID            = &Error{Code: CodeBadAppID, Status: http.StatusBadRequest, Message: "app id is invalid"}
	ErrAppNotAllowed       = &Error{Code: CodeAppNotAllowed, Status: http.StatusForbidden, Message: "the computer's owner has not allowed this app to be used from other devices"}
	ErrAppNotFound         = &Error{Code: CodeNotFound, Status: http.StatusNotFound, Message: "app is no longer available in the host catalog"}
	ErrAppNotLaunchable    = &Error{Code: CodeNotLaunchable, Status: http.StatusConflict, Message: "this app has no supported launch action"}
	ErrLaunchBusy          = &Error{Code: CodeLaunchBusy, Status: http.StatusConflict, Message: "another app launch is in progress"}
	ErrNoInteractiveUser   = &Error{Code: CodeNoSession, Status: http.StatusServiceUnavailable, Message: "the host has no active graphical desktop session"}
	ErrLauncherUnavailable = &Error{Code: CodeLaunchUnavailable, Status: http.StatusServiceUnavailable, Message: "the host app launcher is unavailable"}
	ErrLaunchFailed        = &Error{Code: CodeLaunchFailed, Status: http.StatusBadGateway, Message: "the host could not start this app"}
	ErrBadProcessID        = &Error{Code: CodeBadProcessID, Status: http.StatusBadRequest, Message: "process id is invalid"}
	ErrKillRateLimited     = &Error{Code: CodeKillRateLimited, Status: http.StatusTooManyRequests, Message: "too many process kill attempts; try again shortly"}
	ErrKillFailed          = &Error{Code: CodeKillFailed, Status: http.StatusBadGateway, Message: "the host could not stop this process"}
	ErrProcessNotAvailable = &Error{Code: CodeIconNotAvailable, Status: http.StatusNotFound, Message: "this process is not available"}
)

// Expected failures of the provider calls. Any other error is an internal failure.
var (
	ErrProviderUnsupported = errors.New("apps: platform has no app catalog")
	ErrProviderMissing     = errors.New("apps: native app tool is unavailable")
	ErrNoDesktopSession    = errors.New("apps: no interactive desktop session")
	ErrGone                = errors.New("apps: app is no longer registered")
	ErrNotLaunchable       = errors.New("apps: app has no supported launch action")
	ErrStartFailed         = errors.New("apps: native launch failed")
)

// App is one catalog entry as the client sees it.
type App struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Icon        string `json:"icon,omitempty"`
	Category    string `json:"category,omitempty"`
	Launchable  bool   `json:"launchable"`
	// Running is true while the host has a process of this app. Processes lists them for a caller who may launch apps, and is omitted otherwise.
	Running   bool          `json:"running"`
	Processes []ProcessInfo `json:"processes,omitempty"`
}

// Listing is a provider's entry: the public App plus Ref, the platform's registration reference. Ref is never serialized or logged.
type Listing struct {
	App
	Ref string `json:"-"`
}

// Catalog is the app list reported to a caller.
type Catalog struct {
	Platform      string `json:"platform"`
	LaunchAllowed bool   `json:"launchAllowed"`
	Apps          []App  `json:"apps"`
}

// Lister reads the host's app registry and returns the platform name and the entries.
type Lister interface {
	List(ctx context.Context) (platform string, apps []Listing, err error)
}

// Launcher starts one listed app with a fixed native program and no shell.
type Launcher interface {
	Launch(ctx context.Context, app Listing) error
}

// Auditor records an event without failing the caller.
type Auditor interface {
	Try(ev audit.Event)
}

// Config configures a Service. A zero field takes its default, and a nil provider takes the host platform's own.
type Config struct {
	Lister   Lister
	Launcher Launcher
	Icons    IconSource // nil: the host platform's own
	// Processes finds and stops running apps; nil: the host platform's own.
	Processes ProcessSource
	Audit     Auditor // nil: launches are not recorded
	Now       func() time.Time

	CatalogAttempts int
	CatalogWindow   time.Duration
	LaunchAttempts  int
	LaunchWindow    time.Duration
	KillAttempts    int
	KillWindow      time.Duration
	IconAttempts    int
	LimiterDevices  int
	LaunchTimeout   time.Duration
	// Allowlist reports the live app allowlist: when restricted, only the
	// listed app ids may be seen, launched or stopped by a remote device. nil
	// means no restriction.
	Allowlist func() (restricted bool, ids []string)
}

type unrestrictedKey struct{}

// WithUnrestricted returns a context marked as exempt from the allowlist.
func WithUnrestricted(ctx context.Context) context.Context {
	return context.WithValue(ctx, unrestrictedKey{}, true)
}

// allowed reports whether the allowlist lets the caller use app id.
func (s *Service) allowed(ctx context.Context, id string) bool {
	if s.cfg.Allowlist == nil || ctx.Value(unrestrictedKey{}) != nil {
		return true
	}
	restricted, ids := s.cfg.Allowlist()
	if !restricted {
		return true
	}
	for _, a := range ids {
		if a == id {
			return true
		}
	}
	return false
}

// Service lists and launches host apps for authorized callers.
type Service struct {
	cfg       Config
	catalog   *limiter
	launches  *limiter
	kills     *limiter
	icons     *limiter
	iconCache iconCache
	procs     *processTable
	launching chan struct{} // one slot: only one native launch at a time
}

// New returns a Service, filling unset Config fields.
func New(cfg Config) *Service {
	if cfg.Lister == nil || cfg.Launcher == nil {
		l, launcher := platformProviders()
		if cfg.Lister == nil {
			cfg.Lister = l
		}
		if cfg.Launcher == nil {
			cfg.Launcher = launcher
		}
	}
	if cfg.Icons == nil {
		cfg.Icons = platformIcons()
	}
	if cfg.Processes == nil {
		cfg.Processes = platformProcesses()
	}
	if cfg.IconAttempts <= 0 {
		cfg.IconAttempts = DefaultIconAttempts
	}
	if cfg.KillAttempts <= 0 {
		cfg.KillAttempts = DefaultKillAttempts
	}
	if cfg.KillWindow <= 0 {
		cfg.KillWindow = DefaultKillWindow
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.CatalogAttempts <= 0 {
		cfg.CatalogAttempts = DefaultCatalogAttempts
	}
	if cfg.CatalogWindow <= 0 {
		cfg.CatalogWindow = DefaultCatalogWindow
	}
	if cfg.LaunchAttempts <= 0 {
		cfg.LaunchAttempts = DefaultLaunchAttempts
	}
	if cfg.LaunchWindow <= 0 {
		cfg.LaunchWindow = DefaultLaunchWindow
	}
	if cfg.LimiterDevices <= 0 {
		cfg.LimiterDevices = DefaultLimiterDevices
	}
	if cfg.LaunchTimeout <= 0 {
		cfg.LaunchTimeout = DefaultLaunchTimeout
	}
	return &Service{
		cfg:       cfg,
		procs:     newProcessTable(),
		catalog:   newLimiter(cfg.CatalogAttempts, cfg.CatalogWindow, cfg.LimiterDevices),
		launches:  newLimiter(cfg.LaunchAttempts, cfg.LaunchWindow, cfg.LimiterDevices),
		kills:     newLimiter(cfg.KillAttempts, cfg.KillWindow, cfg.LimiterDevices),
		icons:     newLimiter(cfg.IconAttempts, cfg.CatalogWindow, cfg.LimiterDevices),
		launching: make(chan struct{}, 1),
	}
}

// List returns the host's app catalog for caller p. It requires ViewApps, counts against the caller's catalog budget, reports LaunchAllowed, and scans the running processes afresh on each call.
func (s *Service) List(ctx context.Context, p authz.Principal, pol authz.Policy) (Catalog, error) {
	if d := authz.Decide(p, authz.ActionViewApps, authz.Target{}, pol); !d.Allowed {
		return Catalog{}, denied(d, CodeViewDenied)
	}
	if !s.catalog.allow(p.DeviceID, s.cfg.Now()) {
		return Catalog{}, withRetry(ErrCatalogRateLimited, s.catalog.retryAfter(p.DeviceID, s.cfg.Now()))
	}
	platform, listings, err := s.cfg.Lister.List(ctx)
	if err != nil {
		return Catalog{}, listError(err)
	}
	found := normalize(listings)
	launch := authz.Decide(p, authz.ActionLaunchApps, authz.Target{}, pol)
	running := s.scanRunning(ctx, found)
	apps := make([]App, 0, len(found))
	for _, l := range found {
		if !s.allowed(ctx, l.ID) {
			continue
		}
		a := l.App
		if procs := running[l.ID]; len(procs) > 0 {
			a.Running = true
			if launch.Allowed { // process names and ids are for callers who may act on them
				a.Processes = procs
			}
		}
		apps = append(apps, a)
	}
	return Catalog{Platform: platform, LaunchAllowed: launch.Allowed, Apps: apps}, nil
}

// ListAll returns every app the host lists, with no caller checks and no allowlist.
func (s *Service) ListAll(ctx context.Context) (Catalog, error) {
	platform, listings, err := s.cfg.Lister.List(ctx)
	if err != nil {
		return Catalog{}, listError(err)
	}
	found := normalize(listings)
	apps := make([]App, 0, len(found))
	for _, l := range found {
		apps = append(apps, l.App)
	}
	return Catalog{Platform: platform, LaunchAllowed: true, Apps: apps}, nil
}

// Launch starts the app with the opaque id rawID for caller p. It checks the grants, the id shape and the launch budget, then lists the apps afresh, requires the id to be launchable, and starts it with one native launch at a time. Each attempt after the grant check is audited with the id and a fixed outcome label, never the host reference.
func (s *Service) Launch(ctx context.Context, p authz.Principal, pol authz.Policy, rawID string) error {
	id, valid := canonicalID(rawID)
	if d := authz.Decide(p, authz.ActionLaunchApps, authz.Target{}, pol); !d.Allowed {
		s.record(p, auditTarget(rawID, valid), "", outcomeDenied)
		return denied(d, CodeLaunchDenied)
	}
	if !valid {
		s.record(p, auditTarget(rawID, false), "", outcomeInvalidID)
		return ErrBadAppID
	}
	if !s.allowed(ctx, id) {
		s.record(p, id, "", outcomeNotAllowed)
		return ErrAppNotAllowed
	}
	if !s.launches.allow(p.DeviceID, s.cfg.Now()) {
		s.record(p, id, "", outcomeRateLimited)
		return withRetry(ErrLaunchRateLimited, s.launches.retryAfter(p.DeviceID, s.cfg.Now()))
	}

	_, listings, err := s.cfg.Lister.List(ctx)
	if err != nil {
		outcome := outcomeCatalogError
		switch {
		case errors.Is(err, ErrProviderUnsupported):
			outcome = outcomeUnsupported
		case errors.Is(err, ErrProviderMissing):
			outcome = outcomeUnavailable
		}
		s.record(p, id, "", outcome)
		return listError(err)
	}
	var selected *Listing
	found := normalize(listings)
	for i := range found {
		if found[i].ID == id {
			selected = &found[i]
			break
		}
	}
	if selected == nil {
		s.record(p, id, "", outcomeNotFound)
		return ErrAppNotFound
	}
	if !selected.Launchable {
		s.record(p, id, selected.Name, outcomeNotLaunchable)
		return ErrAppNotLaunchable
	}

	select {
	case s.launching <- struct{}{}:
		defer func() { <-s.launching }()
	default:
		s.record(p, id, selected.Name, outcomeBusy)
		return withRetry(ErrLaunchBusy, launchBusyRetry)
	}

	launchCtx, cancel := context.WithTimeout(ctx, s.cfg.LaunchTimeout)
	defer cancel()
	if err := s.cfg.Launcher.Launch(launchCtx, *selected); err != nil {
		var outcome string
		var out error
		switch {
		case errors.Is(err, ErrGone):
			outcome, out = outcomeNotFound, ErrAppNotFound
		case errors.Is(err, ErrNotLaunchable):
			outcome, out = outcomeNotLaunchable, ErrAppNotLaunchable
		case errors.Is(err, ErrNoDesktopSession):
			outcome, out = outcomeNoSession, ErrNoInteractiveUser
		case errors.Is(err, ErrProviderMissing):
			outcome, out = outcomeUnavailable, ErrLauncherUnavailable
		default:
			outcome, out = outcomeFailed, ErrLaunchFailed
		}
		s.record(p, id, selected.Name, outcome)
		return out
	}
	s.record(p, id, selected.Name, outcomeStarted)
	return nil
}

// denied returns the error for a refused decision: a missing grant becomes an *Error with the given code, and any other refusal is returned unchanged.
func denied(d authz.Decision, code string) error {
	if errors.Is(d.Err, authz.ErrCapabilityDenied) {
		return &Error{Code: code, Status: http.StatusForbidden, Message: d.Err.Error(), Cause: d.Err}
	}
	return d.Err
}

// listError maps a provider failure to a client error, wrapping any unexpected failure.
func listError(err error) error {
	switch {
	case errors.Is(err, ErrProviderUnsupported):
		return ErrCatalogUnsupported
	case errors.Is(err, ErrProviderMissing):
		return ErrCatalogUnavailable
	}
	return fmt.Errorf("apps: list host apps: %w", err)
}

// appIDPattern matches the shape of an app id.
var appIDPattern = regexp.MustCompile("^" + idPrefix + "[0-9a-f]{" + strconv.Itoa(idHexDigits) + "}$")

// ValidID reports whether raw has the shape of an app id.
func ValidID(raw string) bool { _, ok := canonicalID(raw); return ok }

// canonicalID returns raw and true when it has the shape of an app id.
func canonicalID(raw string) (string, bool) {
	if !appIDPattern.MatchString(raw) {
		return "", false
	}
	return raw, true
}

// auditTarget returns the id when it is well formed, otherwise a short digest, so caller text is never stored.
func auditTarget(raw string, valid bool) string {
	if valid {
		return raw
	}
	sum := sha256.Sum256([]byte(raw))
	return invalidIDPrefix + hex.EncodeToString(sum[:invalidIDDigest])
}

// record writes one app_launch audit entry without failing the launch. The detail holds only the sanitized display name and a fixed outcome label.
func (s *Service) record(p authz.Principal, target, name, outcome string) {
	if s.cfg.Audit == nil {
		return
	}
	detail := "outcome=" + outcome
	if name != "" {
		detail = fmt.Sprintf("name=%q %s", name, detail)
	}
	s.cfg.Audit.Try(audit.Event{Action: audit.ActionAppLaunch, Actor: p.DeviceID, Target: target, Detail: detail, Class: audit.ClassDevice})
}
