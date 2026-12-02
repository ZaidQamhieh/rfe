// Package settings holds the agent's owner-controlled configuration: exposed folders, read-only mode, display name,
// share-link switch, photo-backup folder and bandwidth limits, stored in the settings table.
// Updates validate every field, write the changed ones in one transaction, then notify subscribers.
package settings

import (
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// Keys of the settings table.
const (
	KeyReadOnly        = "readOnly"
	KeyRoots           = "roots"
	KeyAgentName       = "agentName"
	KeyAllowSharing    = "allowSharing"
	KeyPhotoBackupRoot = "photoBackupRoot"
	KeyMaxUploadBPS    = "maxUploadBytesPerSec"
	KeyMaxDownloadBPS  = "maxDownloadBytesPerSec"
	// KeyAppsRestricted and KeyAppsAllowed hold the app allowlist: when
	// restricted, remote devices may only see, run and stop the listed apps.
	KeyAppsRestricted = "appsRestricted"
	KeyAppsAllowed    = "appsAllowed"
	// KeyAddCentral and KeyHostCentral are the owner's account options; both are off when their row is missing.
	KeyAddCentral  = "addCentral"
	KeyHostCentral = "hostCentral"
)

// appsSeparator joins the allowed app ids in their stored row.
const appsSeparator = ","

// Defaults and limits.
const (
	// DefaultFilesFolderName is the folder under the home directory that is exposed by default.
	DefaultFilesFolderName = "RFE Files"
	// DefaultAgentName is the display name used when none is given.
	DefaultAgentName = "RFE agent"
	// DefaultReadOnly and DefaultAllowSharing are the seeds for a new database.
	DefaultReadOnly     = false
	DefaultAllowSharing = false

	MaxAgentNameRunes = 64
	MaxRoots          = 256
	MaxPathBytes      = 4096

	// rootSeparator joins the roots into one settings value.
	rootSeparator = "\n"
	trueValue     = "true"
	falseValue    = "false"
)

// ErrInvalid is matched by every validation failure.
var ErrInvalid = errors.New("invalid setting")

// ErrNoDefaultRoot is returned when a new database has no roots and no home directory is known;
// access is never unrestricted by default.
var ErrNoDefaultRoot = errors.New("settings: no home directory for the default folder and no roots chosen")

// InvalidError names the field and the reason a value was refused.
type InvalidError struct{ Field, Reason string }

func (e *InvalidError) Error() string {
	return fmt.Sprintf("invalid setting %s: %s", e.Field, e.Reason)
}

// Is reports whether the target is ErrInvalid.
func (e *InvalidError) Is(target error) bool { return target == ErrInvalid }

// invalid builds an InvalidError.
func invalid(field, format string, args ...any) error {
	return &InvalidError{Field: field, Reason: fmt.Sprintf(format, args...)}
}

// Store is the database the settings live in.
type Store interface {
	Settings() (map[string]string, error)
	SeedSettings(kv map[string]string) error
	SetSettings(kv map[string]string) error
}

// Settings is the full typed configuration.
type Settings struct {
	ReadOnly bool
	// Roots are the absolute folders the agent may expose; empty means unrestricted access.
	Roots                  []string
	AgentName              string
	AllowSharing           bool
	PhotoBackupRoot        string // empty = not configured
	MaxUploadBytesPerSec   int64  // 0 = unlimited
	MaxDownloadBytesPerSec int64  // 0 = unlimited
	// AppsRestricted turns the app allowlist on, and AllowedApps are the app ids a remote device may then use.
	// Restricted with none allowed means no app at all.
	AppsRestricted bool
	AllowedApps    []string
	// AddCentral and HostCentral are the owner's account options; while both are off, login, registration and account key requests are refused.
	AddCentral  bool
	HostCentral bool
}

// AccountsOn reports whether either account option is on.
func (s Settings) AccountsOn() bool { return s.AddCentral || s.HostCentral }

// Unrestricted reports whether no folder limit is configured.
func (s Settings) Unrestricted() bool { return len(s.Roots) == 0 }

// Update is a partial change: a nil field is left as it is. A non-nil Roots
// pointing at an empty list selects unrestricted access.
type Update struct {
	ReadOnly               *bool
	Roots                  *[]string
	AgentName              *string
	AllowSharing           *bool
	PhotoBackupRoot        *string
	MaxUploadBytesPerSec   *int64
	MaxDownloadBytesPerSec *int64
	AppsRestricted         *bool
	AllowedApps            *[]string
	AddCentral             *bool
	HostCentral            *bool
}

// Change lists the fields that changed, as delivered to subscribers.
type Change struct{ Old, New Settings }

// Options seeds the settings of a database that has none yet. Rows already
// stored always win over these.
type Options struct {
	// HomeDir is the signed-in user's home directory; the default root is
	// HomeDir/DefaultFilesFolderName.
	HomeDir string
	// RootsExplicit says the owner chose SeedRoots: used as given, and an empty
	// list means unrestricted. When false SeedRoots is ignored and the default
	// folder is used.
	RootsExplicit bool
	SeedRoots     []string
	ReadOnly      bool
	AgentName     string
}

// Service is the live settings, safe for concurrent use.
type Service struct {
	st   Store
	opts Options

	updMu sync.Mutex // serialises Update including its notifications
	mu    sync.RWMutex
	cur   Settings

	subMu  sync.Mutex
	nextID int
	subs   map[int]func(Change)
}

// Initialised reports whether the database already holds the settings (the roots row exists).
func Initialised(st Store) (bool, error) {
	kv, err := st.Settings()
	if err != nil {
		return false, err
	}
	_, ok := kv[KeyRoots]
	return ok, nil
}

// Open loads the stored settings, seeding any missing key first. An existing roots row, even an empty one, is kept.
// A stored value that cannot be parsed is an error naming its key, never replaced by a default.
func Open(st Store, opts Options) (*Service, error) {
	kv, err := st.Settings()
	if err != nil {
		return nil, fmt.Errorf("settings: read: %w", err)
	}
	seed := map[string]string{}
	// A new database (no roots row) starts with the app allowlist on and nothing allowed; an existing one starts with it off.
	_, rootsSeeded := kv[KeyRoots]
	if _, ok := kv[KeyAppsRestricted]; !ok && !rootsSeeded {
		seed[KeyAppsRestricted] = formatBool(true)
	}
	if _, ok := kv[KeyReadOnly]; !ok {
		seed[KeyReadOnly] = formatBool(opts.ReadOnly)
	}
	if _, ok := kv[KeyAllowSharing]; !ok {
		seed[KeyAllowSharing] = formatBool(DefaultAllowSharing)
	}
	if _, ok := kv[KeyAgentName]; !ok {
		seed[KeyAgentName] = seedName(opts)
	}
	if _, ok := kv[KeyRoots]; !ok {
		roots, err := seedRoots(opts)
		if err != nil {
			return nil, err
		}
		seed[KeyRoots] = strings.Join(roots, rootSeparator)
	}
	if len(seed) > 0 {
		if err := st.SeedSettings(seed); err != nil {
			return nil, fmt.Errorf("settings: seed: %w", err)
		}
		// Another process may have seeded first; read back what is stored.
		if kv, err = st.Settings(); err != nil {
			return nil, fmt.Errorf("settings: read: %w", err)
		}
	}
	cur, err := parse(kv, opts)
	if err != nil {
		return nil, err
	}
	return &Service{st: st, opts: opts, cur: cur, subs: map[int]func(Change){}}, nil
}

// seedName returns the display name for a new database.
func seedName(opts Options) string {
	if n := strings.TrimSpace(opts.AgentName); n != "" {
		return n
	}
	return DefaultAgentName
}

// seedRoots returns the roots for a new database: the owner's explicit choice,
// else the default folder under the home directory.
func seedRoots(opts Options) ([]string, error) {
	if opts.RootsExplicit {
		return cleanRootsLoose(opts.SeedRoots), nil
	}
	if opts.HomeDir == "" {
		return nil, ErrNoDefaultRoot
	}
	home, err := filepath.Abs(opts.HomeDir)
	if err != nil {
		return nil, fmt.Errorf("settings: home directory: %w", err)
	}
	return []string{filepath.Join(home, DefaultFilesFolderName)}, nil
}

// parse turns the stored rows into Settings. Empty switch and name values count as unset;
// an empty roots row means unrestricted access.
func parse(kv map[string]string, opts Options) (Settings, error) {
	var s Settings
	var err error
	if s.ReadOnly, err = parseBool(kv, KeyReadOnly, opts.ReadOnly); err != nil {
		return s, err
	}
	if s.AllowSharing, err = parseBool(kv, KeyAllowSharing, DefaultAllowSharing); err != nil {
		return s, err
	}
	if s.AgentName = kv[KeyAgentName]; s.AgentName == "" {
		s.AgentName = seedName(opts)
	}
	s.Roots = cleanRootsLoose(strings.Split(kv[KeyRoots], rootSeparator))
	s.PhotoBackupRoot = kv[KeyPhotoBackupRoot]
	if s.MaxUploadBytesPerSec, err = parseBandwidth(kv, KeyMaxUploadBPS); err != nil {
		return s, err
	}
	if s.MaxDownloadBytesPerSec, err = parseBandwidth(kv, KeyMaxDownloadBPS); err != nil {
		return s, err
	}
	if s.AppsRestricted, err = parseBool(kv, KeyAppsRestricted, false); err != nil {
		return s, err
	}
	s.AllowedApps = cleanAppIDs(strings.Split(kv[KeyAppsAllowed], appsSeparator))
	if s.AddCentral, err = parseBool(kv, KeyAddCentral, false); err != nil {
		return s, err
	}
	if s.HostCentral, err = parseBool(kv, KeyHostCentral, false); err != nil {
		return s, err
	}
	return s, nil
}

// cleanAppIDs trims, drops empties and duplicates and sorts, so equal sets
// compare equal.
func cleanAppIDs(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, id := range in {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}

// parseBool reads a stored "true"/"false"; a missing or empty row gives def.
func parseBool(kv map[string]string, key string, def bool) (bool, error) {
	switch v := kv[key]; v {
	case "":
		return def, nil
	case trueValue:
		return true, nil
	case falseValue:
		return false, nil
	default:
		return false, fmt.Errorf("settings: %s has the stored value %q, expected %q or %q", key, v, trueValue, falseValue)
	}
}

// parseBandwidth reads a stored limit; a value that is not a non-negative
// whole number is an error rather than a silent 0 (which means unlimited).
func parseBandwidth(kv map[string]string, key string) (int64, error) {
	v := kv[key]
	if v == "" {
		return 0, nil
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n < 0 {
		return 0, fmt.Errorf("settings: %s has the stored value %q, expected a whole number of bytes per second (0 = unlimited)", key, v)
	}
	return n, nil
}

// cleanRootsLoose normalises stored roots: blanks and duplicates are dropped, paths are cleaned,
// and relative ones are resolved against the working directory.
func cleanRootsLoose(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, r := range in {
		r = strings.TrimSpace(r)
		if r == "" {
			continue
		}
		c := filepath.Clean(r)
		if abs, err := filepath.Abs(c); err == nil {
			c = abs
		}
		if _, dup := seen[c]; dup {
			continue
		}
		seen[c] = struct{}{}
		out = append(out, c)
	}
	return out
}

// Refresh re-reads the stored rows, adopts them and notifies subscribers if they differ, and reports whether anything changed.
func (s *Service) Refresh() (changed bool, err error) {
	s.updMu.Lock()
	defer s.updMu.Unlock()
	kv, err := s.st.Settings()
	if err != nil {
		return false, fmt.Errorf("settings: read: %w", err)
	}
	next, err := parse(kv, s.opts)
	if err != nil {
		return false, err
	}
	old := s.Get()
	if reflect.DeepEqual(old, next) {
		return false, nil
	}
	s.mu.Lock()
	s.cur = next
	s.mu.Unlock()
	s.notify(Change{Old: old, New: s.Get()})
	return true, nil
}

// Get returns a copy of the current settings.
func (s *Service) Get() Settings {
	s.mu.RLock()
	defer s.mu.RUnlock()
	c := s.cur
	c.Roots = append([]string{}, s.cur.Roots...)
	if len(s.cur.AllowedApps) > 0 {
		c.AllowedApps = append([]string{}, s.cur.AllowedApps...)
	}
	return c
}

// Subscribe registers fn to be called, in order, after each change.
// fn runs without the settings lock held, so it may call Get but must not change settings. The returned function removes the subscription.
func (s *Service) Subscribe(fn func(Change)) (cancel func()) {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	id := s.nextID
	s.nextID++
	s.subs[id] = fn
	return func() {
		s.subMu.Lock()
		defer s.subMu.Unlock()
		delete(s.subs, id)
	}
}

// Update validates every given field, writes the changed ones in one transaction, applies them and notifies subscribers,
// returning the new settings. If anything is invalid or the write fails, nothing changes; an unchanged request writes nothing.
func (s *Service) Update(u Update) (Settings, error) {
	s.updMu.Lock()
	defer s.updMu.Unlock()
	old := s.Get()
	next := old
	rows := map[string]string{}

	if u.ReadOnly != nil && *u.ReadOnly != old.ReadOnly {
		next.ReadOnly = *u.ReadOnly
		rows[KeyReadOnly] = formatBool(next.ReadOnly)
	}
	if u.AllowSharing != nil && *u.AllowSharing != old.AllowSharing {
		next.AllowSharing = *u.AllowSharing
		rows[KeyAllowSharing] = formatBool(next.AllowSharing)
	}
	if u.AgentName != nil {
		name, err := validateName(*u.AgentName)
		if err != nil {
			return old, err
		}
		if name != old.AgentName {
			next.AgentName = name
			rows[KeyAgentName] = name
		}
	}
	if u.Roots != nil {
		roots, err := validateRoots(*u.Roots)
		if err != nil {
			return old, err
		}
		if !sameList(roots, old.Roots) {
			next.Roots = roots
			rows[KeyRoots] = strings.Join(roots, rootSeparator)
		}
	}
	if u.AppsRestricted != nil && *u.AppsRestricted != old.AppsRestricted {
		next.AppsRestricted = *u.AppsRestricted
		rows[KeyAppsRestricted] = formatBool(next.AppsRestricted)
	}
	if u.AddCentral != nil && *u.AddCentral != old.AddCentral {
		next.AddCentral = *u.AddCentral
		rows[KeyAddCentral] = formatBool(next.AddCentral)
	}
	if u.HostCentral != nil && *u.HostCentral != old.HostCentral {
		next.HostCentral = *u.HostCentral
		rows[KeyHostCentral] = formatBool(next.HostCentral)
	}
	if u.AllowedApps != nil {
		ids := cleanAppIDs(*u.AllowedApps)
		if !sameList(ids, old.AllowedApps) {
			next.AllowedApps = ids
			rows[KeyAppsAllowed] = strings.Join(ids, appsSeparator)
		}
	}
	if u.PhotoBackupRoot != nil {
		p, err := validatePhotoRoot(*u.PhotoBackupRoot)
		if err != nil {
			return old, err
		}
		if p != old.PhotoBackupRoot {
			next.PhotoBackupRoot = p
			rows[KeyPhotoBackupRoot] = p
		}
	}
	for _, b := range []struct {
		key string
		in  *int64
		to  *int64
		was int64
	}{
		{KeyMaxUploadBPS, u.MaxUploadBytesPerSec, &next.MaxUploadBytesPerSec, old.MaxUploadBytesPerSec},
		{KeyMaxDownloadBPS, u.MaxDownloadBytesPerSec, &next.MaxDownloadBytesPerSec, old.MaxDownloadBytesPerSec},
	} {
		if b.in == nil {
			continue
		}
		if *b.in < 0 {
			return old, invalid(b.key, "%d is negative; use 0 for unlimited", *b.in)
		}
		if *b.in != b.was {
			*b.to = *b.in
			rows[b.key] = strconv.FormatInt(*b.in, 10)
		}
	}

	if len(rows) == 0 {
		return old, nil
	}
	if err := s.st.SetSettings(rows); err != nil {
		return old, fmt.Errorf("settings: save: %w", err)
	}
	s.mu.Lock()
	s.cur = next
	s.mu.Unlock()
	s.notify(Change{Old: old, New: s.Get()})
	return s.Get(), nil
}

// notify calls every subscriber with c.
func (s *Service) notify(c Change) {
	s.subMu.Lock()
	fns := make([]func(Change), 0, len(s.subs))
	for id := 0; id < s.nextID; id++ {
		if fn, ok := s.subs[id]; ok {
			fns = append(fns, fn)
		}
	}
	s.subMu.Unlock()
	for _, fn := range fns {
		fn(c)
	}
}

// formatBool is the stored text of a switch.
func formatBool(b bool) string {
	if b {
		return trueValue
	}
	return falseValue
}

// sameList reports whether a and b hold the same strings in the same order.
func sameList(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// hasControl reports whether s has a control character (a newline included).
func hasControl(s string) bool {
	return strings.IndexFunc(s, unicode.IsControl) >= 0
}

// validateName checks a display name and returns it trimmed.
func validateName(in string) (string, error) {
	name := strings.TrimSpace(in)
	switch {
	case name == "":
		return "", invalid(KeyAgentName, "must not be empty")
	case !utf8.ValidString(name) || hasControl(name):
		return "", invalid(KeyAgentName, "must be plain text without control characters")
	case utf8.RuneCountInString(name) > MaxAgentNameRunes:
		return "", invalid(KeyAgentName, "is longer than %d characters", MaxAgentNameRunes)
	}
	return name, nil
}

// validateAbsPath checks that one folder path for field is absolute and returns it cleaned.
func validateAbsPath(field, in string) (string, error) {
	p := strings.TrimSpace(in)
	switch {
	case p == "":
		return "", invalid(field, "a path must not be blank")
	case !utf8.ValidString(p) || hasControl(p):
		return "", invalid(field, "path %q has invalid characters", p)
	case len(p) > MaxPathBytes:
		return "", invalid(field, "a path is longer than %d bytes", MaxPathBytes)
	case !filepath.IsAbs(p):
		return "", invalid(field, "path %q is not absolute", p)
	}
	return filepath.Clean(p), nil
}

// validateRoots checks the roots list and returns it cleaned and without duplicates; an empty list is accepted.
func validateRoots(in []string) ([]string, error) {
	if len(in) > MaxRoots {
		return nil, invalid(KeyRoots, "more than %d folders", MaxRoots)
	}
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, r := range in {
		c, err := validateAbsPath(KeyRoots, r)
		if err != nil {
			return nil, err
		}
		if _, dup := seen[c]; dup {
			continue
		}
		seen[c] = struct{}{}
		out = append(out, c)
	}
	return out, nil
}

// validatePhotoRoot checks the photo-backup folder; empty clears it.
func validatePhotoRoot(in string) (string, error) {
	if strings.TrimSpace(in) == "" {
		return "", nil
	}
	return validateAbsPath(KeyPhotoBackupRoot, in)
}

// The production database implements Store.
var _ Store = (*store.DB)(nil)
