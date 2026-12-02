package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/apps"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/authz"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/legacyimport"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/settings"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

// cliName is the program's name in messages that tell the owner what to run.
const cliName = "rfe"

// File grants named on the command line (`allow <id> browse,upload`). "none"
// clears them all; "wake" is accepted and ignored (this agent has no such grant).
const (
	grantBrowse    = "browse"
	grantDownload  = "download"
	grantUpload    = "upload"
	grantModify    = "modify"
	grantDelete    = "delete"
	grantShare     = "share"
	grantWake      = "wake"
	grantNone      = "none"
	grantSeparator = ","
)

// Errors of the admin commands.
var (
	// ErrBadArgument marks a command-line mistake (an unknown grant name, an empty id).
	ErrBadArgument = errors.New("bad argument")
	// ErrNoDatabase is returned when the data directory has no database yet.
	ErrNoDatabase = errors.New("no agent database in the data directory (has the agent been started?)")
	// ErrAuditNotRecorded marks a committed change whose audit row could not be written.
	ErrAuditNotRecorded = errors.New("change saved, audit row failed")
	// ErrNotStarted is returned when a folder limit is set before the agent ever stored its allowed folders.
	ErrNotStarted = errors.New("the agent has not stored its allowed folders yet; start it once first")
)

// offlineActorPrefix starts the audit actor of a change written directly to the database (--offline).
const offlineActorPrefix = "offline:"

// Admin is the break-glass handle on a data directory's database, used while no daemon runs.
// Its changes go through the pairing service and are audited as offline:<operating-system user id>.
type Admin struct {
	dataDir string
	db      *store.DB
	svc     *pairing.Service
	log     *audit.Log
	actor   pairing.Actor
	lock    *datalock.Lock // held for the life of an offline Admin; nil for OpenAdmin

	auditMu     sync.Mutex
	auditFailed []error // audit rows that could not be written; reported by Close
}

// OpenAdminOffline takes the data directory lock without waiting and opens the database; the lock is released by Close.
// It fails with a lock error, before touching the database, while another process holds the lock.
func OpenAdminOffline(dataDir string) (*Admin, error) {
	lock, err := datalock.TryAcquire(dataDir, datalock.Options{})
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, ErrNoDatabase // the folder does not exist: the admin commands never create one
		}
		return nil, err
	}
	a, err := OpenAdmin(dataDir)
	if err != nil {
		lock.Close()
		return nil, err
	}
	a.lock = lock
	a.actor = pairing.Actor{Name: offlineActorPrefix + osUserID(), Admin: true}
	return a, nil
}

// osUserID is the operating-system user id of this process (the SID text on Windows), or "unknown".
func osUserID() string {
	if u, err := user.Current(); err == nil && u.Uid != "" {
		return u.Uid
	}
	if uid := os.Getuid(); uid >= 0 {
		return strconv.Itoa(uid)
	}
	return "unknown"
}

// OpenAdmin opens the database of dataDir without taking the lock, which must already be held.
// It writes nothing when there is no database and refuses an old database that has not been imported.
func OpenAdmin(dataDir string) (*Admin, error) {
	if err := checkImported(dataDir); err != nil {
		return nil, err
	}
	path := filepath.Join(dataDir, legacyimport.NewDBName)
	if _, err := os.Stat(path); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, ErrNoDatabase
		}
		return nil, err
	}
	cert, err := security.LoadCert(dataDir)
	if err != nil {
		return nil, fmt.Errorf("certificate: %w", err)
	}
	db, err := store.Open(path)
	if err != nil {
		return nil, err
	}
	a := &Admin{dataDir: dataDir, db: db, actor: pairing.PC}
	a.log = audit.New(db, audit.Options{OnError: a.noteAuditFailure})
	svc, err := pairing.New(pairing.Options{Store: db, Fingerprint: security.Fingerprint(cert), Audit: a.log})
	if err != nil {
		db.Close()
		return nil, err
	}
	a.svc = svc
	return a, nil
}

// noteAuditFailure remembers an audit row that could not be written, so Close can report it.
func (a *Admin) noteAuditFailure(action string, err error) {
	a.auditMu.Lock()
	defer a.auditMu.Unlock()
	a.auditFailed = append(a.auditFailed, fmt.Errorf("%s: %w", action, err))
}

// auditFailure is nil when every audit row was written, else an error wrapping ErrAuditNotRecorded.
func (a *Admin) auditFailure() error {
	a.auditMu.Lock()
	defer a.auditMu.Unlock()
	if len(a.auditFailed) == 0 {
		return nil
	}
	return fmt.Errorf("%w: %w", ErrAuditNotRecorded, errors.Join(a.auditFailed...))
}

// Close releases the database and, for an offline Admin, the data directory lock. It also returns the audit failures
// recorded by this Admin, wrapping ErrAuditNotRecorded.
func (a *Admin) Close() error {
	err := a.db.Close()
	if a.lock != nil {
		err = errors.Join(err, a.lock.Close())
	}
	return errors.Join(err, a.auditFailure())
}

// adminDevice is a device as the admin commands print it: the HTTP Device shape
// plus the "can..." names the desktop app reads for the six file grants.
type adminDevice struct {
	api.DeviceJSON
	CanBrowse   bool `json:"canBrowse"`
	CanDownload bool `json:"canDownload"`
	CanUpload   bool `json:"canUpload"`
	CanModify   bool `json:"canModify"`
	CanDelete   bool `json:"canDelete"`
	CanShare    bool `json:"canShare"`
}

// adminDeviceFromAPI maps an API device to the admin shape: every API key is kept and the six file grants
// are repeated under their "can..." names.
func adminDeviceFromAPI(d api.DeviceJSON) adminDevice {
	return adminDevice{
		DeviceJSON: d,
		CanBrowse:  d.Browse, CanDownload: d.Download, CanUpload: d.Upload,
		CanModify: d.Modify, CanDelete: d.Delete, CanShare: d.Share,
	}
}

// adminDeviceOf converts a stored device to the admin shape, mapping its fields as the API does.
func adminDeviceOf(d store.Device) adminDevice {
	return adminDeviceFromAPI(api.DeviceJSON{
		ID: d.ID, Label: d.Label, Created: d.Created, LastSeen: d.LastSeen, Revoked: d.Revoked,
		LastAddress: d.LastAddress, LastVersion: d.LastVersion, JailRoot: d.JailRoot,
		ReadOnly: d.ReadOnly, ViewApps: d.ViewApps, LaunchApps: d.LaunchApps,
		Browse: d.CanBrowse, Download: d.CanDownload, Upload: d.CanUpload, Modify: d.CanModify,
		Delete: d.CanDelete, Share: d.CanShare, Wake: d.CanWake, ViaLogin: d.IsAdmin(),
	})
}

// pendingOut is one waiting pairing request as the admin commands print it.
type pendingOut struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	MatchCode string `json:"matchCode"`
	RemoteIP  string `json:"remoteIp"`
	Replaces  string `json:"replaces"`
	ExpiresAt string `json:"expiresAt"`
}

// writeJSON prints v as one JSON line.
func writeJSON(out io.Writer, v any) error { return json.NewEncoder(out).Encode(v) }

// Devices prints every paired device as a JSON array.
func (a *Admin) Devices(out io.Writer) error {
	list, err := a.db.Devices()
	if err != nil {
		return err
	}
	res := make([]adminDevice, 0, len(list))
	for _, d := range list {
		res = append(res, adminDeviceOf(d))
	}
	return writeJSON(out, res)
}

// deviceID resolves what the owner typed to a device id: an exact id, else the
// only id that starts with it.
func (a *Admin) deviceID(arg string) (string, error) {
	if arg == "" {
		return "", fmt.Errorf("%w: the device id is empty", ErrBadArgument)
	}
	list, err := a.db.Devices()
	if err != nil {
		return "", err
	}
	ids := make([]string, 0, len(list))
	for _, d := range list {
		ids = append(ids, d.ID)
	}
	return pickDeviceID(arg, ids)
}

// pickDeviceID resolves what the owner typed against the known device ids: an exact id, else the only id that starts with it.
func pickDeviceID(arg string, ids []string) (string, error) {
	if arg == "" {
		return "", fmt.Errorf("%w: the device id is empty", ErrBadArgument)
	}
	if slices.Contains(ids, arg) {
		return arg, nil
	}
	var match []string
	for _, id := range ids {
		if strings.HasPrefix(id, arg) {
			match = append(match, id)
		}
	}
	switch len(match) {
	case 0:
		return "", pairing.ErrDeviceNotFound
	case 1:
		return match[0], nil
	}
	return "", fmt.Errorf("%d devices match %q; give more of the id", len(match), arg)
}

// Revoke stops a device's token from working.
func (a *Admin) Revoke(idArg string) error {
	id, err := a.deviceID(idArg)
	if err != nil {
		return err
	}
	return a.svc.Revoke(a.actor, id)
}

// Remove deletes a device and its share links.
func (a *Admin) Remove(idArg string) error {
	id, err := a.deviceID(idArg)
	if err != nil {
		return err
	}
	return a.svc.Remove(a.actor, id)
}

// update applies a patch to a device that is not revoked; a revoked device is frozen, as over HTTP.
func (a *Admin) update(idArg string, p pairing.DevicePatch) error {
	id, err := a.deviceID(idArg)
	if err != nil {
		return err
	}
	cur, err := a.db.DeviceByID(id)
	if err != nil {
		return err
	}
	if cur == nil {
		return pairing.ErrDeviceNotFound
	}
	if cur.Revoked {
		return pairing.ErrDeviceRevoked
	}
	return a.svc.UpdateDevice(a.actor, id, p)
}

// parseGrants turns "browse,upload" (or "none") into the six file grants and reports the Wake-on-LAN grant separately through wakeNamed.
func parseGrants(list string) (authz.Grants, error) {
	var g authz.Grants
	if list == grantNone {
		return g, nil
	}
	for _, name := range strings.Split(list, grantSeparator) {
		switch name {
		case grantBrowse:
			g.Browse = true
		case grantDownload:
			g.Download = true
		case grantUpload:
			g.Upload = true
		case grantModify:
			g.Modify = true
		case grantDelete:
			g.Delete = true
		case grantShare:
			g.Share = true
		case grantWake:
			// not a file grant; wakeNamed reads it
		default:
			return g, fmt.Errorf("%w: unknown permission %q (use %s, or %s)", ErrBadArgument, name,
				strings.Join([]string{grantBrowse, grantDownload, grantUpload, grantModify, grantDelete, grantShare}, grantSeparator), grantNone)
		}
	}
	return g, nil
}

// wakeNamed reports whether a permission list names the Wake-on-LAN grant.
func wakeNamed(list string) bool {
	for _, name := range strings.Split(list, grantSeparator) {
		if name == grantWake {
			return true
		}
	}
	return false
}

// Allow sets the file grants and the Wake-on-LAN grant of a device to exactly the named ones; a list without wake turns it off.
func (a *Admin) Allow(idArg, list string) error {
	g, err := parseGrants(list)
	if err != nil {
		return err
	}
	wake := wakeNamed(list)
	return a.update(idArg, pairing.DevicePatch{Files: &g, Wake: &wake})
}

// ReadOnly turns a device's read-only mode on or off.
func (a *Admin) ReadOnly(idArg string, on bool) error {
	return a.update(idArg, pairing.DevicePatch{ReadOnly: &on})
}

// Apps sets whether a device may see the host's apps and whether it may launch them (launching needs seeing; the other combination is refused).
func (a *Admin) Apps(idArg string, view, launch bool) error {
	return a.update(idArg, pairing.DevicePatch{Apps: &authz.Grants{ViewApps: view, LaunchApps: launch}})
}

// Jail confines a device to a folder inside the allowed folders; "" lifts the limit.
func (a *Admin) Jail(idArg, path string) error {
	jail := ""
	if path != "" {
		var err error
		if jail, err = a.validateJail(path); err != nil {
			return err
		}
	}
	return a.update(idArg, pairing.DevicePatch{Jail: &jail})
}

// noSeed is the settings store of a read-only open: it never writes a default row.
type noSeed struct{ *store.DB }

// SeedSettings writes nothing.
func (noSeed) SeedSettings(map[string]string) error { return nil }

// appsPolicyOut is the apps policy output: the allowlist and every app the host lists, so the owner can choose from it.
type appsPolicyOut struct {
	Restricted bool       `json:"restricted"`
	Allowed    []string   `json:"allowed"`
	Platform   string     `json:"platform"`
	Apps       []apps.App `json:"apps"`
}

// appsSettings opens the stored settings without seeding any row.
func (a *Admin) appsSettings() (*settings.Service, error) {
	ok, err := settings.Initialised(a.db)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, ErrNotStarted
	}
	return settings.Open(noSeed{a.db}, settings.Options{})
}

// AppsPolicy prints the app allowlist with the host's full app list as JSON.
// A catalog that cannot be read leaves apps empty rather than failing the policy.
func (a *Admin) AppsPolicy(ctx context.Context, out io.Writer) error {
	st, err := a.appsSettings()
	if err != nil {
		return err
	}
	cur := st.Get()
	res := appsPolicyOut{Restricted: cur.AppsRestricted, Allowed: cur.AllowedApps, Apps: []apps.App{}}
	if res.Allowed == nil {
		res.Allowed = []string{}
	}
	if cat, err := apps.New(apps.Config{}).ListAll(ctx); err == nil {
		res.Platform, res.Apps = cat.Platform, cat.Apps
	}
	return writeJSON(out, res)
}

// SetAppsPolicy stores the allowlist: restricted turns it on or off, allowed replaces the list.
// Every id must have the shape of an app id; a running daemon picks up the change within a second.
func (a *Admin) SetAppsPolicy(restricted bool, allowed []string) error {
	for _, id := range allowed {
		if !apps.ValidID(id) {
			return fmt.Errorf("%w: %q is not an app id", ErrBadArgument, id)
		}
	}
	st, err := a.appsSettings()
	if err != nil {
		return err
	}
	if allowed == nil {
		allowed = []string{}
	}
	if _, err = st.Update(settings.Update{AppsRestricted: &restricted, AllowedApps: &allowed}); err != nil {
		return err
	}
	a.log.Try(audit.Event{Action: audit.ActionAppsPolicyChanged, Actor: a.actor.AuditName(), Target: "apps", Detail: "restricted,allowed"})
	return nil
}

// validateJail checks root against the allowed folders, with the same check the daemon applies over HTTP.
// It writes no settings.
func (a *Admin) validateJail(root string) (string, error) {
	ok, err := settings.Initialised(a.db)
	if err != nil {
		return "", err
	}
	if !ok {
		return "", ErrNotStarted
	}
	st, err := settings.Open(noSeed{a.db}, settings.Options{})
	if err != nil {
		return "", err
	}
	h, err := newHub(a.db, st, []string{a.dataDir}, "", func(string, ...any) {})
	if err != nil {
		return "", err
	}
	defer h.close()
	clean, err := h.validateJail(root)
	if err != nil {
		return "", fmt.Errorf("that folder is not inside the folders this agent shares: %w", err)
	}
	return clean, nil
}

// PairRequests prints the pairing requests waiting for an answer as a JSON array.
func (a *Admin) PairRequests(out io.Writer) error {
	list, err := a.svc.ListPending(a.actor)
	if err != nil {
		return err
	}
	res := make([]pendingOut, 0, len(list))
	for _, p := range list {
		res = append(res, pendingOut{
			ID: p.ID, Label: p.Label, MatchCode: p.MatchCode, RemoteIP: p.RemoteIP,
			Replaces: p.Replaces, ExpiresAt: p.ExpiresAt.UTC().Format(time.RFC3339),
		})
	}
	return writeJSON(out, res)
}

// Decide approves or rejects the waiting request whose id starts with idArg (any
// request when idArg is empty and only one waits). Zero or several matches is an error.
func (a *Admin) Decide(idArg string, approve bool) error {
	list, err := a.svc.ListPending(a.actor)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(list))
	for _, p := range list {
		ids = append(ids, p.ID)
	}
	id, err := pickPending(idArg, ids)
	if err != nil {
		return err
	}
	return a.svc.Decide(a.actor, id, approve)
}

// pickPending finds the one waiting request whose id starts with idArg; an empty idArg needs exactly one waiting request.
// Zero or several matches is an error.
func pickPending(idArg string, ids []string) (string, error) {
	var match []string
	for _, id := range ids {
		if strings.HasPrefix(id, idArg) {
			match = append(match, id)
		}
	}
	if len(match) != 1 {
		return "", fmt.Errorf("%d waiting requests match; give the id from `%s pair requests`", len(match), cliName)
	}
	return match[0], nil
}

// Audit prints the newest n audit entries (the log's default page when n is out of range) as a JSON array.
func (a *Admin) Audit(out io.Writer, n int) error {
	page, err := a.log.List(n, 0)
	if err != nil {
		return err
	}
	return writeJSON(out, page.Entries)
}

// infoJSON is the info output: the data directory, the live database file and the program's version.
type infoJSON struct {
	DataDir  string `json:"dataDir"`
	Database string `json:"database"`
	Version  string `json:"version"`
}

// RunInfo prints the data directory, its database file and version, as JSON or
// as text. It reads nothing from disk and writes nothing.
func RunInfo(dataDir, version string, asJSON bool, out io.Writer) error {
	abs, err := filepath.Abs(dataDir)
	if err != nil {
		return err
	}
	info := infoJSON{DataDir: abs, Database: filepath.Join(abs, legacyimport.NewDBName), Version: version}
	if asJSON {
		return writeJSON(out, info)
	}
	_, err = fmt.Fprintf(out, "data directory: %s\ndatabase: %s\nversion: %s\n", info.DataDir, info.Database, info.Version)
	return err
}
