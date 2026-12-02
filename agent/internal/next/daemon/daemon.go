// Package daemon builds every service of the agent from a data directory, adapts them to the HTTP layer,
// serves the web companion beside the API, and runs the TLS listener.
package daemon

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
	"github.com/ZaidQamhieh/rfe/agent/internal/events"
	"github.com/ZaidQamhieh/rfe/agent/internal/localapi"
	"github.com/ZaidQamhieh/rfe/agent/internal/netinfo"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/apps"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/hostops"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/legacyimport"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/minclient"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/rootfs"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/settings"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/system"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/thumbs"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/transfer"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
	"github.com/ZaidQamhieh/rfe/agent/internal/sidecar"
	"github.com/ZaidQamhieh/rfe/agent/internal/webui"
)

const (
	// APIVersion is the protocol revision this agent speaks.
	APIVersion  = 3
	DefaultAddr = ":8765"
	EnvDataDir  = "RFE_DATA_DIR"

	dataDirName     = ".rfe"
	fallbackAgent   = "host-agent"
	fallbackCfgName = "rfe"

	transfersDirName = "transfers"
	thumbsDirName    = "thumbs"
	updatesDirName   = "updates"
	trashDirName     = "trash"
	linuxTrashParent = "Trash"

	dataDirPerm    os.FileMode = 0o700
	updatesDirPerm os.FileMode = 0o755
	rootDirPerm    os.FileMode = 0o755

	shareURLScheme = "https://"

	// Server timeouts: headers arrive quickly, while file transfers stream for a long time on slow links.
	readHeaderTimeout = 10 * time.Second
	transferTimeout   = 30 * time.Minute
	idleTimeout       = 2 * time.Minute
	shutdownTimeout   = 10 * time.Second
	// cutRequestGrace is how long a request may keep running after Shutdown ended its connection; busyPoll is
	// how often Shutdown looks again.
	cutRequestGrace = 5 * time.Second
	busyPoll        = 10 * time.Millisecond
	tlsMinVersion   = tls.VersionTLS12

	featurePairRequest = "pairRequest"
)

// features are the optional capability ids reported to clients.
var features = []string{featurePairRequest}

// ErrNeedsImport is returned when the data directory holds an old database but no new one.
var ErrNeedsImport = errors.New("this data directory has an old agent database that was not imported yet: run `rfe import --check` and then `rfe import`")

// Options configures a Daemon.
type Options struct {
	Addr          string // listen address; its port is advertised
	Name          string // display name of a new database
	DataDir       string
	Roots         []string // folders seeding a new database
	RootsExplicit bool     // Roots was chosen by the owner (empty means unrestricted)
	ReadOnly      bool     // seeds a new database
	Version       string

	// BeforeOpen runs just before the database is opened and migrated; its failures are its own to log.
	BeforeOpen func(dataDir string)
	// Started runs once the listeners are up and returns the function that stops what it started.
	Started func(d *Daemon) (stop func())

	// TrashDir overrides the trash folder (default: the desktop trash on Linux,
	// else <data>/trash). Restarter overrides the host restart.
	TrashDir  string
	Restarter api.Restarter
	Logf      func(format string, args ...any) // default log.Printf
	// Now is the clock of the pairing rules, the audit log and the API's rate limits; default time.Now.
	Now func() time.Time
}

// nowClock adapts a clock function to the API's Clock.
type nowClock func() time.Time

// Now returns the function's time.
func (f nowClock) Now() time.Time { return f() }

// Daemon is the running agent: its services and its handler.
type Daemon struct {
	opts        Options
	logf        func(string, ...any)
	db          *store.DB
	settings    *settings.Service
	hub         *hub
	events      *events.Hub
	pairing     *pairing.Service
	transfers   *transfer.Manager
	sidecars    *sidecarSet
	search      *searchAdapter
	cert        tls.Certificate
	fingerprint string
	apiCfg      api.Config
	handler     http.Handler

	stopSweeper  func()
	cancelSub    func()
	stopApps     func()         // ends the running-app watcher
	stopDevices  func()         // ends the device-table watcher
	stopSettings func()         // ends the settings watcher
	lock         *datalock.Lock // the data-dir lock, released last by Close

	busy atomic.Int64 // requests the servers' handler is running now

	mu       sync.Mutex
	servers  []*http.Server
	local    *localapi.Listener // the local socket, nil until StartLocal; closed by Close
	localSrv *http.Server       // the server on local, so Close can end its live connections
	once     sync.Once
}

// DefaultDataDir is the data directory when -data is not given: $RFE_DATA_DIR,
// else ~/.rfe, else the OS config folder.
func DefaultDataDir() string {
	if env := os.Getenv(EnvDataDir); env != "" {
		return env
	}
	home, err := os.UserHomeDir()
	if err != nil {
		if dir, cfgErr := os.UserConfigDir(); cfgErr == nil {
			return filepath.Join(dir, fallbackCfgName)
		}
		return dataDirName
	}
	return filepath.Join(home, dataDirName)
}

// DefaultName is the display name when -name is not given: the host name.
func DefaultName() string {
	if h, err := os.Hostname(); err == nil && h != "" {
		return h
	}
	return fallbackAgent
}

// defaultTrashDir is the trash folder: the desktop trash on Linux, else a folder under the data directory.
func defaultTrashDir(dataDir string) string {
	if runtime.GOOS == "linux" {
		base := os.Getenv("XDG_DATA_HOME")
		if base == "" {
			if home, err := os.UserHomeDir(); err == nil {
				base = filepath.Join(home, ".local", "share")
			}
		}
		if base != "" {
			return filepath.Join(base, linuxTrashParent)
		}
	}
	return filepath.Join(dataDir, trashDirName)
}

// checkImported refuses a data directory that holds an old database and no new one.
func checkImported(dataDir string) error {
	_, newErr := os.Stat(filepath.Join(dataDir, legacyimport.NewDBName))
	if newErr == nil {
		return nil
	}
	if _, oldErr := os.Stat(filepath.Join(dataDir, legacyimport.OldDBName)); oldErr == nil {
		return ErrNeedsImport
	}
	return nil
}

// reachableAddresses turns the listen address into host:port pairs a phone can dial: a named host is kept as given,
// and a wildcard bind resolves to the LAN and Tailscale addresses.
func reachableAddresses(listenAddr string) (lan, tailscale string) {
	host, port, err := net.SplitHostPort(listenAddr)
	if err != nil {
		return "", ""
	}
	if host != "" && host != "0.0.0.0" && host != "::" {
		return listenAddr, ""
	}
	info := netinfo.Detect()
	if info.LAN != "" {
		lan = net.JoinHostPort(info.LAN, port)
	}
	if info.Tailscale != "" {
		tailscale = net.JoinHostPort(info.Tailscale, port)
	}
	return lan, tailscale
}

// New builds every service and the handler, and releases what was already built on failure.
// The returned Daemon must be closed.
func New(opts Options) (d *Daemon, err error) {
	if opts.Logf == nil {
		opts.Logf = log.Printf
	}
	logf := opts.Logf
	// Takes the data dir lock first; it is held until Close.
	lock, err := datalock.Acquire(opts.DataDir, datalock.Options{CreateDir: true, DirMode: dataDirPerm})
	if err != nil {
		return nil, fmt.Errorf("data dir: %w", err)
	}
	defer func() {
		if err != nil {
			lock.Close() // a failure before the services exist; built.Close below releases it otherwise
		}
	}()
	if err = checkImported(opts.DataDir); err != nil {
		return nil, err
	}
	cert, err := security.LoadOrCreateCert(opts.DataDir)
	if err != nil {
		return nil, fmt.Errorf("tls: %w", err)
	}
	// Cleanup closes the services built so far.
	built := &Daemon{opts: opts, logf: logf, cert: cert, fingerprint: security.Fingerprint(cert), lock: lock}
	defer func() {
		if err != nil {
			built.Close()
		}
	}()
	if err = built.buildServices(); err != nil {
		return nil, err
	}
	if err = built.buildAPI(); err != nil {
		return nil, err
	}
	return built, nil
}

// buildServices opens the database and creates the services that need no HTTP wiring.
func (d *Daemon) buildServices() (err error) {
	o := d.opts
	if o.BeforeOpen != nil {
		o.BeforeOpen(o.DataDir)
	}
	if d.db, err = store.Open(filepath.Join(o.DataDir, legacyimport.NewDBName)); err != nil {
		return fmt.Errorf("store: %w", err)
	}
	home, _ := os.UserHomeDir()
	if d.settings, err = settings.Open(d.db, settings.Options{
		HomeDir: home, RootsExplicit: o.RootsExplicit, SeedRoots: o.Roots, ReadOnly: o.ReadOnly, AgentName: o.Name,
	}); err != nil {
		return fmt.Errorf("settings: %w", err)
	}
	if !o.RootsExplicit && home != "" {
		def := filepath.Join(home, settings.DefaultFilesFolderName)
		if slices.ContainsFunc(d.settings.Get().Roots, func(r string) bool { return filepath.Clean(r) == def }) {
			if err = os.MkdirAll(def, rootDirPerm); err != nil {
				return fmt.Errorf("default folder: %w", err)
			}
		}
	}
	trashDir := o.TrashDir
	if trashDir == "" {
		trashDir = defaultTrashDir(o.DataDir)
	}
	if d.hub, err = newHub(d.db, d.settings, []string{o.DataDir}, trashDir, d.logf); err != nil {
		return fmt.Errorf("folders: %w", err)
	}
	d.sidecars = startSidecars(func() []string { return d.settings.Get().Roots }, d.logf)
	d.cancelSub = d.settings.Subscribe(func(ch settings.Change) {
		d.hub.onSettings(ch)
		if !slices.Equal(ch.Old.Roots, ch.New.Roots) {
			d.sidecars.rebuildIndex()
		}
	})
	d.search = &searchAdapter{hub: d.hub, settings: d.settings, indexer: d.sidecars.indexer()}
	return nil
}

// buildAPI creates the services behind the HTTP layer, assembles their configuration and builds the handler
// (API under /v1, web companion elsewhere).
func (d *Daemon) buildAPI() error {
	o := d.opts
	auditLog := audit.New(d.db, audit.Options{Now: o.Now, OnError: func(action string, err error) {
		d.logf("audit: %s not recorded: %v", action, err)
	}})
	var clock api.Clock // nil selects the API's system clock
	if o.Now != nil {
		clock = nowClock(o.Now)
	}
	lan, ts := reachableAddresses(o.Addr)
	pair, err := pairing.New(pairing.Options{
		Store: d.db, Fingerprint: d.fingerprint, AgentName: d.settings.Get().AgentName,
		Address: lan, TailscaleAddress: ts, Audit: auditLog, Now: o.Now,
		OnPairRequest: func(p pairing.Prompt) {
			d.logf("pairing request %s from %q at %s: match code %s; approve it from a signed-in device", p.ID, p.Label, p.IP, p.SAS)
		},
	})
	if err != nil {
		return fmt.Errorf("pairing: %w", err)
	}
	d.pairing = pair

	// The floor comes from the compiled-in value and min-client.json in the data dir.
	// A damaged file stops the start.
	floor, err := minclient.Open(o.DataDir)
	if err != nil {
		return fmt.Errorf("minimum client apiVersion: %w", err)
	}

	_, port, _ := net.SplitHostPort(o.Addr)
	sys, err := system.New(system.Config{
		Version: o.Version, APIVersion: APIVersion, Features: features, Port: port, MinClient: floor.Get,
		Fingerprint: d.fingerprint, Started: time.Now(), Settings: d.settings,
		Network: system.DetectedNetwork{}, Disk: system.DiskAt(o.DataDir), Counts: d.db,
		Sidecars: system.ProcessSidecars{}, Logf: d.logf,
	})
	if err != nil {
		return fmt.Errorf("system: %w", err)
	}

	if d.transfers, err = transfer.New(transfer.Config{Dir: filepath.Join(o.DataDir, transfersDirName), Store: d.db, Logf: d.logf}); err != nil {
		return fmt.Errorf("transfer: %w", err)
	}
	d.stopSweeper = d.transfers.StartSweeper(transfer.DefaultSweepInterval)

	thumbCfg := thumbs.Config{CacheDir: filepath.Join(o.DataDir, thumbsDirName), Notify: sidecar.Note, Logf: d.logf}
	if r := d.sidecars.renderer(); r != nil {
		thumbCfg.Renderer = r
	}
	thumbSvc, err := thumbs.New(thumbCfg)
	if err != nil {
		return fmt.Errorf("thumbs: %w", err)
	}

	updatesDir := filepath.Join(o.DataDir, updatesDirName)
	if err := os.MkdirAll(updatesDir, updatesDirPerm); err != nil {
		return fmt.Errorf("updates dir: %w", err)
	}
	var restarter api.Restarter = hostops.NewRestarter()
	if o.Restarter != nil {
		restarter = o.Restarter
	}

	d.events = events.NewHub()
	appSvc := apps.New(apps.Config{Audit: auditLog, Allowlist: func() (bool, []string) {
		cur := d.settings.Get()
		return cur.AppsRestricted, cur.AllowedApps
	}})
	d.stopApps = startAppsWatcher(appSvc, d.events, d.logf)
	d.stopDevices = startDevicesWatcher(d.db, d.events, d.transfers.DropDevice, d.logf)
	d.stopSettings = startSettingsWatcher(d.settings, d.events, d.logf)
	bundleRoot := os.Getenv("RFE_BUNDLE_ROOT")
	d.apiCfg = api.Config{
		Clock:   clock,
		Pairing: pair, Devices: d.db, System: sys, Policy: d.settings,
		Apps:      appSvc,
		Files:     &filesProvider{hub: d.hub},
		Transfers: &transferAdapter{mgr: d.transfers, hub: d.hub},
		Uploads:   d.db,
		Misc: api.MiscServices{
			Search: d.search, Thumbs: thumbSvc, ThumbSets: d.thumbSet,
			Shares:       &shareAdapter{hub: d.hub},
			ShareBaseURL: func() string { return shareBase(lan) },
			Settings:     d.settings, Audit: auditLog, AccountServer: pair,
		},
		Host: api.HostServices{
			Users: d.db, Logs: hostops.Journal{}, Restart: restarter,
			Wake: hostops.NewWaker(hostops.UDPBroadcast{}, hostops.WakerOptions{}), Updates: hostops.NewUpdates(updatesDir),
			Backups: backupStatus{dataDir: o.DataDir, bundleRoot: bundleRoot, logf: d.logf},
			// POST /users, POST /system/backups and /system/update/* need the owner's account option, which is off by default (SR-16).
			// While it is off, login, register, the account routes and account creation over HTTPS are refused.
			Accounts:      accountAdapter{db: d.db, check: pair},
			AccountOption: func() bool { return d.settings.Get().AccountsOn() },
			Snapshots:     &backupTaker{dataDir: o.DataDir, version: o.Version, logf: d.logf},
			Update: &updateAdapter{dataDir: o.DataDir, installed: o.Version, root: bundleRoot,
				db: d.db, logf: d.logf},
		},
		Events:    d.events,
		MinClient: floor.Cached, APIVersion: APIVersion,
		ValidateJail: d.hub.validateJail,
		Logger:       log.New(logWriter{d.logf}, "", 0),
	}
	apiHandler, err := api.New(d.apiCfg)
	if err != nil {
		return fmt.Errorf("api: %w", err)
	}
	mux := http.NewServeMux()
	mux.Handle(api.PathPrefix+"/", apiHandler)
	mux.Handle("/", webui.Handler())
	d.handler = mux
	return nil
}

// shareBase is the scheme and address a share link starts with; empty makes the API use the Host of the request.
func shareBase(lan string) string {
	if lan == "" {
		return ""
	}
	return shareURLScheme + lan
}

// thumbSet gives the thumbnail service the folders of a caller confined to a jail; releasing it is a no-op.
func (d *Daemon) thumbSet(jail string) (*rootfs.Set, func(), error) {
	set, err := d.hub.setFor(jail)
	return set, func() {}, err
}

// logWriter turns the log.Logger the API writes to into calls of a logf function.
type logWriter struct{ logf func(string, ...any) }

// Write logs one line.
func (w logWriter) Write(p []byte) (int, error) {
	w.logf("%s", string(p))
	return len(p), nil
}

// DataDir is the data directory the daemon runs in.
func (d *Daemon) DataDir() string { return d.opts.DataDir }

// DB returns the open database.
func (d *Daemon) DB() *store.DB { return d.db }

// Handler returns the daemon's HTTP handler: the API under /v1 and the web companion everywhere else.
func (d *Daemon) Handler() http.Handler { return d.handler }

// Fingerprint returns the lowercase hex SHA-256 of the TLS certificate.
func (d *Daemon) Fingerprint() string { return d.fingerprint }

// newServer builds the TLS http.Server for the handler.
func (d *Daemon) newServer(addr string) *http.Server {
	srv := &http.Server{
		Addr:    addr,
		Handler: d.counted(d.handler),
		TLSConfig: &tls.Config{
			Certificates: []tls.Certificate{d.cert},
			MinVersion:   tlsMinVersion,
		},
		ReadHeaderTimeout: readHeaderTimeout,
		ReadTimeout:       transferTimeout,
		WriteTimeout:      transferTimeout,
		IdleTimeout:       idleTimeout,
	}
	d.mu.Lock()
	d.servers = append(d.servers, srv)
	d.mu.Unlock()
	return srv
}

// Serve answers HTTPS (and HTTP/2) on ln until Shutdown; it returns nil after a
// clean shutdown.
func (d *Daemon) Serve(ln net.Listener) error {
	err := d.newServer(ln.Addr().String()).ServeTLS(ln, "", "")
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

// counted wraps a handler so Shutdown can tell how many requests are still running.
func (d *Daemon) counted(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		d.busy.Add(1)
		defer d.busy.Add(-1)
		h.ServeHTTP(w, r)
	})
}

// Shutdown stops every listener and waits for requests in flight until ctx's deadline. Connections still busy
// then are closed, which is normal during a long transfer (the client resumes it later) and is not an error.
// It returns an error if closing fails, if ctx is cancelled, or if a request keeps running afterwards.
func (d *Daemon) Shutdown(ctx context.Context) error {
	// Open event streams never finish on their own, so they are ended first.
	if d.events != nil {
		d.events.Close()
	}
	d.mu.Lock()
	srvs := slices.Clone(d.servers)
	d.mu.Unlock()
	var errs []error
	cut, interrupted := false, int64(0)
	for _, s := range srvs {
		err := s.Shutdown(ctx)
		if errors.Is(err, context.DeadlineExceeded) {
			if !cut {
				cut, interrupted = true, d.busy.Load()
			}
			err = s.Close()
		}
		if err != nil {
			errs = append(errs, err)
		}
	}
	if cut {
		d.logf("stopping: closed the connections still open after the grace period (requests in progress: %d); clients can resume their transfers", interrupted)
		if err := d.waitIdle(cutRequestGrace); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// waitIdle waits until no request is running, so the services can be closed safely; it fails after the limit.
func (d *Daemon) waitIdle(limit time.Duration) error {
	expired := time.After(limit)
	tick := time.NewTicker(busyPoll)
	defer tick.Stop()
	for {
		n := d.busy.Load()
		if n == 0 {
			return nil
		}
		select {
		case <-expired:
			return fmt.Errorf("%d requests still running %s after their connections were closed", n, limit)
		case <-tick.C:
		}
	}
}

// Close releases every service. It is safe to call twice.
func (d *Daemon) Close() {
	d.once.Do(func() {
		d.mu.Lock()
		local, localSrv := d.local, d.localSrv
		d.mu.Unlock()
		if localSrv != nil { // first: no local request may run while the services close; Shutdown lets one finish, Close ends the rest
			ctx, cancel := context.WithTimeout(context.Background(), localCloseGrace)
			if err := localSrv.Shutdown(ctx); err != nil {
				d.logf("local API: shutdown: %v", err)
			}
			cancel()
			if err := localSrv.Close(); err != nil {
				d.logf("local API: close server: %v", err)
			}
		}
		if local != nil { // the socket goes before the lock
			if err := local.Close(); err != nil {
				d.logf("local API: close: %v", err)
			}
		}
		if d.stopDevices != nil { // before the transfer engine closes: it calls into it
			d.stopDevices()
		}
		if d.stopSettings != nil {
			d.stopSettings()
		}
		if d.stopSweeper != nil {
			d.stopSweeper()
		}
		if d.transfers != nil {
			if err := d.transfers.Close(); err != nil {
				d.logf("transfer: close: %v", err)
			}
		}
		if d.sidecars != nil {
			d.sidecars.stop()
		}
		if d.cancelSub != nil {
			d.cancelSub()
		}
		if d.stopApps != nil {
			d.stopApps()
		}
		if d.events != nil {
			d.events.Close()
		}
		if d.hub != nil {
			d.hub.close()
		}
		if d.db != nil {
			if err := d.db.Close(); err != nil {
				d.logf("store: close: %v", err)
			}
		}
		if d.lock != nil { // after the database is closed: the next process may open it as soon as this lets go
			if err := d.lock.Close(); err != nil {
				d.logf("data dir lock: release: %v", err)
			}
		}
	})
}
