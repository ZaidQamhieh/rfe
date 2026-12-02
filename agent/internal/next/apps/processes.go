package apps

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/authz"
)

// Limits on running-process data.
const (
	// MaxProcessesPerApp caps the processes listed (and killable) for one app.
	MaxProcessesPerApp = 64
	// MaxProcessesTotal caps the processes listed over all apps in one scan.
	MaxProcessesTotal = 256
	// maxProcessNameBytes cuts a process name (the kernel's comm is 15 bytes).
	maxProcessNameBytes = 32

	processIDPrefix = "proc_"
	processIDBytes  = 16 // bytes of HMAC kept; 32 hex digits
	processKeyBytes = 32
	fallbackName    = "process"
)

// ErrProcessGone is what a ProcessSource returns from Signal when the process
// no longer exists, is no longer the one that was scanned, or cannot be signalled
// safely (for instance the kernel has no pidfd support).
var ErrProcessGone = errors.New("apps: process is gone or is not the scanned one")

// processIDPattern is the shape of an opaque process id.
var processIDPattern = regexp.MustCompile("^" + processIDPrefix + "[0-9a-f]{" + strconv.Itoa(2*processIDBytes) + "}$")

// Process is one running process of an app, as a ProcessSource saw it. Tag is
// the launch tag the process carries (the app's desktop-file reference). None
// of it, apart from the sanitized name, ever reaches a client.
type Process struct {
	PID       int
	StartTime uint64 // kernel start time: tells a recycled PID from the original
	Name      string // the kernel's short process name
	Tag       string
}

// ProcessInfo is what a client sees of a process (openapi HostApp.processes).
type ProcessInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ProcessSource finds and stops the processes that belong to apps. Scan must
// leave out the agent itself, its ancestors and anything unsafe to stop. Signal
// re-checks that the process is still the scanned one immediately before it
// sends SIGTERM (or SIGKILL when force) and returns ErrProcessGone otherwise.
type ProcessSource interface {
	Scan(ctx context.Context) ([]Process, error)
	Signal(ctx context.Context, p Process, force bool) error
}

// noProcesses is the source of a platform without process tracking.
type noProcesses struct{}

func (noProcesses) Scan(context.Context) ([]Process, error)     { return nil, nil }
func (noProcesses) Signal(context.Context, Process, bool) error { return ErrProcessGone }

// processTable holds the key that makes process ids unguessable and the
// processes of the latest scan, by app id and then by process id.
type processTable struct {
	key   []byte
	mu    sync.Mutex
	index map[string]map[string]Process
}

// newProcessTable returns a table with a fresh random key.
func newProcessTable() *processTable {
	key := make([]byte, processKeyBytes)
	if _, err := rand.Read(key); err != nil {
		panic("apps: no randomness for process ids: " + err.Error()) // crypto/rand does not fail on supported hosts
	}
	return &processTable{key: key}
}

// id derives the opaque id of process p of app appID: a keyed HMAC over the
// app id, PID and start time, so it never shows the PID and never matches a
// recycled one.
func (t *processTable) id(appID string, p Process) string {
	m := hmac.New(sha256.New, t.key)
	fmt.Fprintf(m, "%s\x00%d\x00%d", appID, p.PID, p.StartTime)
	return processIDPrefix + hex.EncodeToString(m.Sum(nil)[:processIDBytes])
}

// replace swaps in the processes of a new scan.
func (t *processTable) replace(index map[string]map[string]Process) {
	t.mu.Lock()
	t.index = index
	t.mu.Unlock()
}

// lookup returns the process with id procID that the latest scan found for app appID.
func (t *processTable) lookup(appID, procID string) (Process, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	p, ok := t.index[appID][procID]
	return p, ok
}

// scanRunning scans the host once and matches the processes to the listed apps
// by exact launch tag. It remembers them for Kill and returns the client view,
// capped per app and in total. A failed scan only hides the running state: the
// catalog is still served.
func (s *Service) scanRunning(ctx context.Context, listings []Listing) map[string][]ProcessInfo {
	procs, err := s.cfg.Processes.Scan(ctx)
	if err != nil {
		s.procs.replace(nil)
		return nil
	}
	byTag := make(map[string][]Process)
	for _, p := range procs {
		if p.PID > 1 && p.Tag != "" {
			byTag[p.Tag] = append(byTag[p.Tag], p)
		}
	}
	index := make(map[string]map[string]Process)
	view := make(map[string][]ProcessInfo)
	total := 0
	for _, l := range listings {
		if !filepath.IsAbs(l.Ref) {
			continue
		}
		ps := byTag[l.Ref]
		sort.Slice(ps, func(i, j int) bool {
			if ps[i].StartTime != ps[j].StartTime {
				return ps[i].StartTime < ps[j].StartTime
			}
			return ps[i].PID < ps[j].PID
		})
		for _, p := range ps {
			if len(view[l.ID]) >= MaxProcessesPerApp || total >= MaxProcessesTotal {
				break
			}
			id := s.procs.id(l.ID, p)
			if index[l.ID] == nil {
				index[l.ID] = make(map[string]Process)
			}
			index[l.ID][id] = p
			view[l.ID] = append(view[l.ID], ProcessInfo{ID: id, Name: cleanProcessName(p.Name)})
			total++
		}
	}
	s.procs.replace(index)
	return view
}

// cleanProcessName makes a kernel process name safe to show: control and
// non-printable characters are dropped, it is cut to maxProcessNameBytes, and an
// empty result becomes a fixed word.
func cleanProcessName(name string) string {
	var b strings.Builder
	for _, r := range displayName(name) {
		if !unicode.IsPrint(r) {
			continue
		}
		if b.Len()+utf8.RuneLen(r) > maxProcessNameBytes {
			break
		}
		b.WriteRune(r)
	}
	if out := strings.TrimSpace(b.String()); out != "" {
		return out
	}
	return fallbackName
}

// Kill stops one process of the app with opaque id rawAppID: SIGTERM, or SIGKILL
// when force. The caller needs the kill grants (view and launch, not read-only).
// processID must be an id from this service's own latest scan for that very app;
// a raw PID is never accepted. The source re-verifies the process right before
// signalling. Every attempt after the grant check is audited with a fixed
// outcome label only (no PID, process id or host path).
func (s *Service) Kill(ctx context.Context, p authz.Principal, pol authz.Policy, rawAppID, processID string, force bool) error {
	appID, valid := canonicalID(rawAppID)
	if d := authz.Decide(p, authz.ActionKillApps, authz.Target{}, pol); !d.Allowed {
		s.record(p, auditTarget(rawAppID, valid), "", outcomeKillDenied)
		return denied(d, CodeLaunchDenied)
	}
	if !valid {
		s.record(p, auditTarget(rawAppID, false), "", outcomeKillInvalidID)
		return ErrBadAppID
	}
	if !s.allowed(ctx, appID) {
		s.record(p, appID, "", outcomeNotAllowed)
		return ErrAppNotAllowed
	}
	if !processIDPattern.MatchString(processID) {
		s.record(p, appID, "", outcomeKillInvalidID)
		return ErrBadProcessID
	}
	if !s.kills.allow(p.DeviceID, s.cfg.Now()) {
		s.record(p, appID, "", outcomeKillRateLimited)
		return withRetry(ErrKillRateLimited, s.kills.retryAfter(p.DeviceID, s.cfg.Now()))
	}
	proc, ok := s.procs.lookup(appID, processID)
	if !ok {
		s.record(p, appID, "", outcomeKillUnavailable)
		return ErrProcessNotAvailable
	}
	if err := s.cfg.Processes.Signal(ctx, proc, force); err != nil {
		if errors.Is(err, ErrProcessGone) {
			s.record(p, appID, "", outcomeKillUnavailable)
			return ErrProcessNotAvailable
		}
		s.record(p, appID, "", outcomeKillFailed)
		return ErrKillFailed
	}
	outcome := outcomeKillTerminated
	if force {
		outcome = outcomeKillKilled
	}
	s.record(p, appID, "", outcome)
	return nil
}

// all returns the processes the latest scan found for app appID.
func (t *processTable) all(appID string) []Process {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]Process, 0, len(t.index[appID]))
	for _, p := range t.index[appID] {
		out = append(out, p)
	}
	return out
}

// KillAll stops every process of the app that the latest listing showed, in one
// request that counts once against the kill limit: SIGTERM, or SIGKILL when
// force. It returns how many signals were delivered; processes that already
// exited are skipped, and ErrProcessNotAvailable means none was left to signal.
// Grants and auditing are those of Kill.
func (s *Service) KillAll(ctx context.Context, p authz.Principal, pol authz.Policy, rawAppID string, force bool) (int, error) {
	appID, valid := canonicalID(rawAppID)
	if d := authz.Decide(p, authz.ActionKillApps, authz.Target{}, pol); !d.Allowed {
		s.record(p, auditTarget(rawAppID, valid), "", outcomeKillDenied)
		return 0, denied(d, CodeLaunchDenied)
	}
	if !valid {
		s.record(p, auditTarget(rawAppID, false), "", outcomeKillInvalidID)
		return 0, ErrBadAppID
	}
	if !s.allowed(ctx, appID) {
		s.record(p, appID, "", outcomeNotAllowed)
		return 0, ErrAppNotAllowed
	}
	if !s.kills.allow(p.DeviceID, s.cfg.Now()) {
		s.record(p, appID, "", outcomeKillRateLimited)
		return 0, withRetry(ErrKillRateLimited, s.kills.retryAfter(p.DeviceID, s.cfg.Now()))
	}
	procs := s.procs.all(appID)
	sent, failed := 0, false
	for _, proc := range procs {
		if err := s.cfg.Processes.Signal(ctx, proc, force); err != nil {
			if !errors.Is(err, ErrProcessGone) {
				failed = true
			}
			continue
		}
		sent++
	}
	switch {
	case sent == 0 && failed:
		s.record(p, appID, "", outcomeKillFailed)
		return 0, ErrKillFailed
	case sent == 0:
		s.record(p, appID, "", outcomeKillUnavailable)
		return 0, ErrProcessNotAvailable
	}
	outcome := outcomeKillTerminated
	if force {
		outcome = outcomeKillKilled
	}
	s.record(p, appID, "", outcome)
	return sent, nil
}

// ProcessSignature scans the host once and returns a digest of the tagged
// processes found (tag, PID and start time of each). It differs between two
// calls exactly when an app process started, ended or was replaced, so a watcher
// can announce a change without listing the catalog.
func (s *Service) ProcessSignature(ctx context.Context) (string, error) {
	procs, err := s.cfg.Processes.Scan(ctx)
	if err != nil {
		return "", err
	}
	rows := make([]string, 0, len(procs))
	for _, p := range procs {
		if p.PID > 1 && p.Tag != "" {
			rows = append(rows, fmt.Sprintf("%s\x00%d\x00%d", p.Tag, p.PID, p.StartTime))
		}
	}
	sort.Strings(rows)
	sum := sha256.Sum256([]byte(strings.Join(rows, "\n")))
	return hex.EncodeToString(sum[:]), nil
}
