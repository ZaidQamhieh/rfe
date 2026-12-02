package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

// Limits and fixed texts of the host-administration routes.
const (
	// addUserPerMinute is how many POST /users calls one source may make a minute over HTTPS.
	addUserPerMinute = 5
	// maxLimiterSources bounds the limiter's memory; a full table refuses new sources (fail closed).
	maxLimiterSources = 1024
	// maxUsernameBytes is the byte limit on an account name.
	maxUsernameBytes = 128

	msgAccountsOff      = "adding accounts from a device is turned off on this computer"
	msgNotOwnerDevice   = "only a device signed in as the account owner may add accounts"
	msgAddUserLimited   = "too many attempts, try again in a minute"
	msgNeedCurrentPass  = "enter your current password to add an account"
	msgBadUsername      = "the username must be 1 to 128 characters without control characters or surrounding spaces"
	msgBadNewPassword   = "the password must be at least 8 characters and at most 72 bytes"
	msgBackupBusy       = "a backup is already running or was just taken, try again in a moment"
	msgUpdateBusy       = "another update step is already running"
	msgUpdateNoLauncher = "this agent was not started by the launcher, so it cannot be updated from here"
	msgUpdateRefused    = "the version is invalid, not staged, or not newer than the installed one"
	msgTransfersBusy    = "transfers are in progress; wait for them or pass force"
)

// Errors that a host-administration service reports.
var (
	// ErrBackupBusy is a backup already running, or one whose file name is already taken (same second).
	ErrBackupBusy = errors.New("backup busy")
	// ErrUpdateBusy is another update step in progress.
	ErrUpdateBusy = errors.New("update step already running")
	// ErrUpdateNoLauncher is an agent that has no launcher install root, so there is nothing to stage into.
	ErrUpdateNoLauncher = errors.New("agent is not running under the launcher")
	// ErrUpdateRefused is a version that is invalid, not staged or not newer than the installed one.
	ErrUpdateRefused = errors.New("update refused")
	// ErrTransfersBusy is an apply refused because transfers are running and force was not set.
	ErrTransfersBusy = errors.New("transfers in progress")
)

// AccountService creates login accounts and checks an owner's password.
// It hashes passwords itself and reports a taken account name as an error.
type AccountService interface {
	CreateAccount(username, password string) error
	// CheckPassword reports whether password is the password of the account username; remote is the
	// caller's address, used to count failed attempts.
	CheckPassword(username, password, remote string) (bool, error)
}

// BackupInfo is the answer of POST /system/backups: the archive's file name (never a path), size and time.
type BackupInfo struct {
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	Created int64  `json:"created"` // Unix seconds
}

// BackupTaker writes one manual snapshot of the agent's data into its backup folder, readable by the owner only
// (0600). It reports a busy backup as an error and never touches a passphrase or an off-site copy.
type BackupTaker interface {
	TakeBackup() (BackupInfo, error)
}

// UpdateInfo is the answer of POST /system/update/check.
type UpdateInfo struct {
	Installed string `json:"installed"`
	Available bool   `json:"available"` // a newer release exists for this platform
	Version   string `json:"version"`
	Released  int64  `json:"released"` // Unix seconds
	Size      int64  `json:"size"`
}

// UpdateStaged is the answer of POST /system/update/stage.
type UpdateStaged struct {
	Version       string `json:"version"`
	AlreadyStaged bool   `json:"alreadyStaged"`
	TrialRan      bool   `json:"trialRan"`
	MinClientAPI  int    `json:"minClientApi"` // the floor the release asks for; already raised when above 0
}

// UpdateApplied is the answer of POST /system/update/apply.
type UpdateApplied struct {
	Version         string `json:"version"`
	Pending         bool   `json:"pending"`
	RestartRequired bool   `json:"restartRequired"`
}

// UpdateService checks, stages and applies a signed host update; no request chooses the manifest address or install root.
// It reports busy, no-launcher, refused and transfers-busy conditions as errors.
type UpdateService interface {
	Check(ctx context.Context) (UpdateInfo, error)
	Stage(ctx context.Context, force bool) (UpdateStaged, error)
	Apply(ctx context.Context, version string, force bool) (UpdateApplied, error)
}

// registerHostAdminHandlers adds the handlers of POST /users, POST /system/backups and /system/update/*.
func registerHostAdminHandlers(s *Server, m map[string]handlerFunc) {
	m[routeKey(post, "/users")] = s.userCreate
	m[routeKey(post, "/system/backups")] = s.backupCreate
	m[routeKey(post, "/system/update/check")] = s.updateCheck
	m[routeKey(post, "/system/update/stage")] = s.updateStage
	m[routeKey(post, "/system/update/apply")] = s.updateApply
}

// userCreateBody is the JSON of POST /users. CurrentPassword is the calling owner's own password (HTTPS only).
type userCreateBody struct {
	Username        string `json:"username"`
	Password        string `json:"password"`
	CurrentPassword string `json:"currentPassword"`
}

// userCreate answers POST /users with 201 and the new account. The local owner may always add one. Over HTTPS the
// account option must be on, the caller must be an owner device that re-enters its password, and each source gets
// five tries a minute; every refusal is audited like a success, without any password.
func (s *Server) userCreate(w http.ResponseWriter, r *http.Request) error {
	svc := s.cfg.Host.Accounts
	if svc == nil {
		return notYet
	}
	c, err := callOf(r)
	if err != nil {
		return err
	}
	fail := func(err error, reason string) error {
		s.auditAdmin(c, audit.ActionUserAddFailed, "", reason)
		return err
	}
	if !c.principal.LocalOwner {
		if !s.accountOptionOn() {
			return fail(&apiError{kind: ErrForbidden, msg: msgAccountsOff}, "refused: account option off")
		}
		if c.device == nil || !c.principal.Admin || c.device.Username == "" {
			return fail(&apiError{kind: ErrForbidden, msg: msgNotOwnerDevice}, "refused: not an owner device")
		}
		if !s.addUserLimit.allow(remoteHost(r), s.clock.Now()) {
			return fail(&apiError{kind: ErrRateLimited, msg: msgAddUserLimited}, "refused: rate limited")
		}
	}
	var body userCreateBody
	if err := decodeJSON(r, &body); err != nil {
		return fail(err, "refused: bad body")
	}
	if !c.principal.LocalOwner {
		if body.CurrentPassword == "" {
			return fail(badRequest(msgNeedCurrentPass), "refused: no current password")
		}
		ok, err := svc.CheckPassword(c.device.Username, body.CurrentPassword, remoteHost(r))
		if err != nil {
			s.logf("api: add user: check owner password: %v", err)
			return fail(err, "failed: owner password check")
		}
		if !ok {
			return fail(pairing.ErrWrongPassword, "refused: wrong current password")
		}
	}
	if !validNewUsername(body.Username) {
		return fail(badRequest(msgBadUsername), "refused: invalid username")
	}
	if !validNewPassword(body.Password) {
		return fail(badRequest(msgBadNewPassword), "refused: invalid password")
	}
	switch err := svc.CreateAccount(body.Username, body.Password); {
	case err == nil:
	case errors.Is(err, store.ErrUsernameTaken):
		return fail(pairing.ErrUsernameTaken, "refused: username taken")
	default:
		s.logf("api: add user: %v", err)
		return fail(err, "failed")
	}
	s.auditAdmin(c, audit.ActionUserAdded, body.Username, "")
	writeJSON(w, http.StatusCreated, UserJSON{Username: body.Username, Created: s.clock.Now().Unix()})
	return nil
}

// validNewUsername accepts a name of 1..128 bytes of valid UTF-8 with no control characters and no surrounding space.
func validNewUsername(name string) bool {
	if name == "" || len(name) > maxUsernameBytes || !utf8.ValidString(name) || strings.TrimSpace(name) != name {
		return false
	}
	return !strings.ContainsFunc(name, unicode.IsControl)
}

// validNewPassword accepts a password within the minimum rune and maximum byte limits.
func validNewPassword(pw string) bool {
	return utf8.ValidString(pw) && utf8.RuneCountInString(pw) >= pairing.MinPasswordRunes && len(pw) <= security.MaxPasswordBytes
}

// backupCreate answers POST /system/backups with 201 and the new archive's name, size and time.
// It is local-owner only; the body is ignored, so no label, path or passphrase can be sent.
func (s *Server) backupCreate(w http.ResponseWriter, r *http.Request) error {
	svc := s.cfg.Host.Snapshots
	if svc == nil {
		return notYet
	}
	c, err := callOf(r)
	if err != nil {
		return err
	}
	info, err := svc.TakeBackup()
	if err != nil {
		s.auditAdmin(c, audit.ActionBackupFailed, "", "")
		if errors.Is(err, ErrBackupBusy) {
			return &apiError{kind: ErrConflict, msg: msgBackupBusy}
		}
		s.logf("api: backup: %v", err)
		return err
	}
	s.auditAdmin(c, audit.ActionBackupCreated, info.Name, "")
	writeJSON(w, http.StatusCreated, info)
	return nil
}

// updateBody is the optional JSON of the stage and apply routes.
type updateBody struct {
	Version string `json:"version"`
	Force   bool   `json:"force"`
}

// readUpdateBody decodes the body when there is one; an empty body means the defaults.
func readUpdateBody(r *http.Request) (updateBody, error) {
	var b updateBody
	if r.Body == nil || r.Body == http.NoBody || r.ContentLength == 0 {
		return b, nil
	}
	return b, decodeJSON(r, &b)
}

// updateError turns a service error into the client's answer and logs the cause.
func (s *Server) updateError(err error) error {
	switch {
	case errors.Is(err, ErrUpdateBusy):
		return &apiError{kind: ErrConflict, msg: msgUpdateBusy}
	case errors.Is(err, ErrTransfersBusy):
		return &apiError{kind: ErrConflict, msg: msgTransfersBusy}
	case errors.Is(err, ErrUpdateNoLauncher):
		return &apiError{kind: ErrNotImplemented, msg: msgUpdateNoLauncher}
	case errors.Is(err, ErrUpdateRefused):
		return badRequest(msgUpdateRefused)
	}
	s.logf("api: update: %v", err)
	return err
}

// updateStep runs one update step under the caller's audit: exactly one row, naming the step and its outcome.
func (s *Server) updateStep(r *http.Request, step string, run func(ctx context.Context) (version string, body any, err error)) (any, error) {
	c, err := callOf(r)
	if err != nil {
		return nil, err
	}
	// The step runs to completion even if the caller disconnects.
	version, body, err := run(context.WithoutCancel(r.Context()))
	detail := "ok"
	if err != nil {
		detail = "failed"
	}
	if version != "" {
		detail += " " + version
	}
	s.auditAdmin(c, audit.ActionSystemUpdate, step, detail)
	if err != nil {
		return nil, s.updateError(err)
	}
	return body, nil
}

// updateCheck answers POST /system/update/check with the newest signed release for this platform.
func (s *Server) updateCheck(w http.ResponseWriter, r *http.Request) error {
	svc := s.cfg.Host.Update
	if svc == nil {
		return notYet
	}
	body, err := s.updateStep(r, "check", func(ctx context.Context) (string, any, error) {
		info, err := svc.Check(ctx)
		return info.Version, info, err
	})
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, body)
	return nil
}

// updateStage answers POST /system/update/stage: download, verify and unpack the release, run the trial and raise
// the client floor the release asks for. It does not switch versions.
func (s *Server) updateStage(w http.ResponseWriter, r *http.Request) error {
	svc := s.cfg.Host.Update
	if svc == nil {
		return notYet
	}
	in, err := readUpdateBody(r)
	if err != nil {
		return err
	}
	body, err := s.updateStep(r, "stage", func(ctx context.Context) (string, any, error) {
		res, err := svc.Stage(ctx, in.Force)
		return res.Version, res, err
	})
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, body)
	return nil
}

// updateApply answers POST /system/update/apply: it records a staged version as pending after a snapshot.
func (s *Server) updateApply(w http.ResponseWriter, r *http.Request) error {
	svc := s.cfg.Host.Update
	if svc == nil {
		return notYet
	}
	in, err := readUpdateBody(r)
	if err != nil {
		return err
	}
	if in.Version == "" {
		return badRequest(msgUpdateRefused)
	}
	body, err := s.updateStep(r, "apply", func(ctx context.Context) (string, any, error) {
		res, err := svc.Apply(ctx, in.Version, in.Force)
		return in.Version, res, err
	})
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, body)
	return nil
}

// sourceLimiter is a fixed-window counter per source key: at most max hits per window.
// The table is bounded; when it is full of live windows a new source is refused.
type sourceLimiter struct {
	mu      sync.Mutex
	max     int
	window  time.Duration
	sources int
	hits    map[string]*limiterWindow
}

type limiterWindow struct {
	start time.Time
	n     int
}

// newSourceLimiter returns a limiter of max hits per window for at most sources keys.
func newSourceLimiter(max int, window time.Duration, sources int) *sourceLimiter {
	return &sourceLimiter{max: max, window: window, sources: sources, hits: make(map[string]*limiterWindow)}
}

// allow counts one hit from key at now and reports whether it is within the limit.
func (l *sourceLimiter) allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	w := l.hits[key]
	if w == nil || now.Sub(w.start) >= l.window {
		if w == nil && len(l.hits) >= l.sources {
			for k, old := range l.hits {
				if now.Sub(old.start) >= l.window {
					delete(l.hits, k)
				}
			}
			if len(l.hits) >= l.sources {
				return false
			}
		}
		l.hits[key] = &limiterWindow{start: now, n: 1}
		return true
	}
	w.n++
	return w.n <= l.max
}
