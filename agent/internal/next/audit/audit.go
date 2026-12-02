// Package audit records and lists account, device and share events. File operations are not recorded. The log keeps only the newest Retention entries.
package audit

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// Action names, as stored and returned in audit entries.
const (
	ActionPair                    = "pair"
	ActionRegister                = "register"
	ActionLogin                   = "login"
	ActionLoginFailed             = "login_failed"
	ActionDeviceRevoked           = "device_revoked"
	ActionDeviceRemoved           = "device_removed"
	ActionDeviceUpdated           = "device_updated" // limit, jail or permission change
	ActionShareCreated            = "share_created"
	ActionShareRevoked            = "share_revoked"
	ActionAgentRestart            = "agent_restart"
	ActionAppLaunch               = "app_launch"
	ActionWake                    = "wake_on_lan"
	ActionAccountServer           = "account_server"
	ActionAccountServerPinChanged = "account_server.pin_changed"
	ActionAppsPolicyChanged       = "apps_policy_changed" // PUT /apps/policy
	ActionSettingsChanged         = "settings_changed"    // PATCH /settings, PUT /settings/bandwidth
	ActionUserRemoved             = "user_removed"        // DELETE /users/{username}
	ActionPairingCodeMinted       = "pairing_code_minted" // POST /pairing/generate; never the code
	ActionPairRequestApproved     = "pair_request_approved"
	ActionPairRequestRejected     = "pair_request_rejected"
	ActionUserAdded               = "user_added"      // POST /users; never the password
	ActionUserAddFailed           = "user_add_failed" // a refused or failed POST /users
	ActionBackupCreated           = "backup_created"  // POST /system/backups; never a path or passphrase
	ActionBackupFailed            = "backup_failed"
	ActionSystemUpdate            = "system_update" // /system/update/{check,stage,apply}; target is the step

	// Pairing lockout, QR and typed-code events. None holds a code, a QR secret or a token.
	ActionPairLocked       = "pair.locked"        // a source was locked; the detail has the length
	ActionPairLockCleared  = "pair.lock_cleared"  // the local owner cleared one source or all
	ActionPairLockReset    = "pair.lock_reset"    // a correct code ended a source's lock history
	ActionPairCodeMismatch = "pair.code_mismatch" // a typed match code did not fit; the detail has the count
	ActionPairLockOverflow = "pair.lock_overflow" // the lock table is full of locks and sources share one bucket
	ActionQRSpent          = "pair.qr_spent"      // the live QR paired a device
	ActionQRClosed         = "pair.qr_closed"     // the live QR was closed before it ran out
)

// Retention classes, chosen by who caused an event. Each class keeps its own newest Retention rows, so anonymous rows cannot evict the owner's or a paired device's rows. An event with no class is the owner's.
const (
	ClassOwner     = store.AuditClassOwner
	ClassDevice    = store.AuditClassDevice
	ClassAnonymous = store.AuditClassAnonymous
)

// WarningPeriod is the minimum gap between two warning rows of the same action.
const WarningPeriod = time.Minute

// Limits on page sizes and retention.
const (
	DefaultLimit     = 100
	MaxLimit         = 500
	DefaultRetention = 5000
	// MaxFieldBytes bounds each of actor, target and detail.
	MaxFieldBytes = 1024
)

// ErrUnknownAction is returned for an action outside the recorded set.
var ErrUnknownAction = errors.New("audit: action is not a recorded event")

// ErrWarningThrottled is returned for a warning row written less than WarningPeriod after the last one of its action; nothing is stored.
var ErrWarningThrottled = errors.New("audit: warning row dropped, one a minute")

// warnings are the actions that report a condition rather than an act.
var warnings = map[string]struct{}{ActionPairLockOverflow: {}}

// recorded is the closed set of accepted actions.
var recorded = map[string]struct{}{
	ActionPair: {}, ActionRegister: {}, ActionLogin: {}, ActionLoginFailed: {},
	ActionDeviceRevoked: {}, ActionDeviceRemoved: {}, ActionDeviceUpdated: {},
	ActionShareCreated: {}, ActionShareRevoked: {}, ActionAgentRestart: {},
	ActionAppLaunch: {}, ActionWake: {}, ActionAccountServer: {}, ActionAccountServerPinChanged: {},
	ActionAppsPolicyChanged: {}, ActionSettingsChanged: {}, ActionUserRemoved: {},
	ActionPairingCodeMinted: {}, ActionPairRequestApproved: {}, ActionPairRequestRejected: {},
	ActionUserAdded: {}, ActionUserAddFailed: {}, ActionBackupCreated: {}, ActionBackupFailed: {}, ActionSystemUpdate: {},
	ActionPairLocked: {}, ActionPairLockCleared: {}, ActionPairLockReset: {}, ActionPairCodeMismatch: {},
	ActionPairLockOverflow: {}, ActionQRSpent: {}, ActionQRClosed: {},
}

// Store is the database the log writes to and reads from.
type Store interface {
	AppendAudit(e store.AuditEntry, retain int) (int64, error)
	ListAudit(limit int, beforeID int64) ([]store.AuditEntry, error)
}

// Entry is one recorded event.
type Entry struct {
	ID     int64     `json:"id"`
	At     time.Time `json:"at"`
	Action string    `json:"action"`
	// Actor is the device label or user name responsible, copied in at write time.
	Actor  string `json:"actor"`
	Target string `json:"target,omitempty"`
	Detail string `json:"detail,omitempty"`
}

// Event is one event to record; the log adds the id and the time.
type Event struct {
	Action, Actor, Target, Detail string
	// Class is the retention class of who caused the event; empty means the owner.
	Class string
}

// Options configures a Log. The zero value of each field selects the default.
type Options struct {
	Now       func() time.Time // default time.Now
	Retention int              // newest entries kept; default DefaultRetention
	// OnError receives a write failure; when unset the failure is dropped.
	OnError func(action string, err error)
}

// Log records and lists audit entries. It is safe for concurrent use.
type Log struct {
	st   Store
	opts Options

	wmu      sync.Mutex
	lastWarn map[string]time.Time // when each warning action was last written
}

// New returns a Log over st, filling unset options with their defaults.
func New(st Store, opts Options) *Log {
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Retention <= 0 {
		opts.Retention = DefaultRetention
	}
	return &Log{st: st, opts: opts, lastWarn: make(map[string]time.Time)}
}

// Record stores one event stamped with the clock's time and trims the log to the retention. It rejects an action outside the recorded set. Actor, target and detail are cleaned first: control characters become spaces, invalid UTF-8 is replaced and each is cut to MaxFieldBytes.
func (l *Log) Record(ev Event) (_ Entry, err error) {
	if _, ok := recorded[ev.Action]; !ok {
		return Entry{}, fmt.Errorf("%w: %q", ErrUnknownAction, ev.Action)
	}
	now := l.opts.Now()
	e := store.AuditEntry{
		At:     now.Unix(),
		Action: ev.Action,
		Actor:  clean(ev.Actor),
		Target: clean(ev.Target),
		Detail: clean(ev.Detail),
		Class:  ev.Class,
	}
	if _, warn := warnings[ev.Action]; warn {
		// The slot is taken before the write and given back if it fails.
		l.wmu.Lock()
		prev, seen := l.lastWarn[ev.Action]
		if seen && now.Sub(prev) < WarningPeriod {
			l.wmu.Unlock()
			return Entry{}, fmt.Errorf("%w: %s", ErrWarningThrottled, ev.Action)
		}
		l.lastWarn[ev.Action] = now
		l.wmu.Unlock()
		defer func() {
			if err == nil {
				return
			}
			l.wmu.Lock()
			if seen {
				l.lastWarn[ev.Action] = prev
			} else {
				delete(l.lastWarn, ev.Action)
			}
			l.wmu.Unlock()
		}()
	}
	id, err := l.st.AppendAudit(e, l.opts.Retention)
	if err != nil {
		return Entry{}, fmt.Errorf("audit: record %s: %w", ev.Action, err)
	}
	e.ID = id
	return toEntry(e), nil
}

// Try records ev and drops any failure, reporting it to Options.OnError when set.
func (l *Log) Try(ev Event) {
	if _, err := l.Record(ev); err != nil && !errors.Is(err, ErrWarningThrottled) && l.opts.OnError != nil {
		l.opts.OnError(ev.Action, err)
	}
}

// Page is one page of entries, newest first. Next is the id to pass as Before
// to read the following (older) page, or 0 when this page reaches the end.
type Page struct {
	Entries []Entry `json:"entries"`
	Next    int64   `json:"-"`
}

// List returns up to limit entries, newest first, older than the entry with id before (0 starts from the newest). A limit outside 1..MaxLimit falls back to DefaultLimit. Entries is never nil.
func (l *Log) List(limit int, before int64) (Page, error) {
	if limit < 1 || limit > MaxLimit {
		limit = DefaultLimit
	}
	// Ask for one extra row to learn whether an older page exists.
	rows, err := l.st.ListAudit(limit+1, before)
	if err != nil {
		return Page{}, fmt.Errorf("audit: list: %w", err)
	}
	more := len(rows) > limit
	if more {
		rows = rows[:limit]
	}
	p := Page{Entries: make([]Entry, 0, len(rows))}
	for _, r := range rows {
		p.Entries = append(p.Entries, toEntry(r))
	}
	if more {
		p.Next = rows[len(rows)-1].ID
	}
	return p, nil
}

// toEntry converts a stored row to the API shape.
func toEntry(r store.AuditEntry) Entry {
	return Entry{ID: r.ID, At: time.Unix(r.At, 0), Action: r.Action, Actor: r.Actor, Target: r.Target, Detail: r.Detail}
}

// clean makes s safe to store and print: valid UTF-8, no control characters,
// at most MaxFieldBytes bytes (cut on a character boundary).
func clean(s string) string {
	s = strings.ToValidUTF8(s, "�")
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
	if len(s) <= MaxFieldBytes {
		return s
	}
	cut := MaxFieldBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut]
}
