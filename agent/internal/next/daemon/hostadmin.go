package daemon

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/backup"
	"github.com/ZaidQamhieh/rfe/agent/internal/hostupdate"
	"github.com/ZaidQamhieh/rfe/agent/internal/launcher"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
	"github.com/ZaidQamhieh/rfe/agent/internal/upgrade"
)

// liveDataMarkers are files only a live agent data dir holds; an update root that contains one is refused.
var liveDataMarkers = []string{store.DBFile, "agent-cert.pem", "agent-key.pem"}

// passwordChecker checks an account password and counts a wrong one on the failed-login budget (FR-20).
type passwordChecker interface {
	CheckAccountPassword(username, password, remote string) (bool, error)
}

// accountAdapter creates accounts and checks the calling owner's password for POST /users,
// counting a wrong one like a failed login.
type accountAdapter struct {
	db    *store.DB
	check passwordChecker
}

// CreateAccount hashes the password and adds the account; a taken name is an error.
func (a accountAdapter) CreateAccount(username, password string) error {
	hash, err := security.HashPassword(password)
	if err != nil {
		return fmt.Errorf("hash password: %w", err)
	}
	return a.db.CreateUser(username, hash)
}

// CheckPassword compares password with the account's hash, taking the same time for an unknown account.
// A wrong one counts on the (account, source) failure counter; a locked source or busy account is a rate-limit error.
func (a accountAdapter) CheckPassword(username, password, remote string) (bool, error) {
	return a.check.CheckAccountPassword(username, password, remote)
}

// backupTaker writes a manual snapshot in-process while the daemon holds the data dir lock.
type backupTaker struct {
	dataDir, version string
	logf             func(string, ...any)
	now              func() time.Time // default time.Now
	mu               sync.Mutex
}

// TakeBackup writes, verifies and records one manual archive under <data dir>/backups (0600) and prunes by the default policy.
// It never reads a passphrase and never writes off-site.
func (b *backupTaker) TakeBackup() (api.BackupInfo, error) {
	if !b.mu.TryLock() {
		return api.BackupInfo{}, api.ErrBackupBusy
	}
	defer b.mu.Unlock()
	now := time.Now
	if b.now != nil {
		now = b.now
	}
	t := now().UTC()
	dest := filepath.Join(b.dataDir, backup.SubdirName)
	// Refuses a second archive in the same second, since archive names have one-second resolution.
	if _, err := os.Lstat(filepath.Join(dest, backup.ArchiveName(backup.LabelManual, t))); err == nil {
		return api.BackupInfo{}, api.ErrBackupBusy
	}
	archive, _, err := backup.Create(b.dataDir, dest, backup.Options{Label: backup.LabelManual, AgentVersion: b.version, Now: func() time.Time { return t }})
	if err != nil {
		return api.BackupInfo{}, fmt.Errorf("backup: %w", err)
	}
	// A backup that cannot be verified is not a backup.
	if _, err := backup.Verify(archive); err != nil {
		return api.BackupInfo{}, fmt.Errorf("backup written but failed verification: %w", err)
	}
	fi, err := os.Stat(archive)
	if err != nil {
		return api.BackupInfo{}, fmt.Errorf("backup: %w", err)
	}
	info := backup.BackupInfo{Time: t, Label: backup.LabelManual, Path: backup.RelativeArchivePath(b.dataDir, archive), Size: fi.Size(), OK: true}
	if err := backup.RecordBackup(b.dataDir, info); err != nil {
		b.log("backups: record status: %v", err) // the archive is safe; only the status file missed it
	}
	if _, err := backup.Prune(dest, backup.DefaultPolicy()); err != nil {
		b.log("backups: prune: %v", err)
	}
	return api.BackupInfo{Name: filepath.Base(archive), Size: fi.Size(), Created: t.Unix()}, nil
}

// log writes one line through logf when there is one.
func (b *backupTaker) log(format string, args ...any) {
	if b.logf != nil {
		b.logf(format, args...)
	}
}

// updateAdapter runs the signed host update steps for /system/update/*. The manifest address is compiled in
// and the install root comes from the RFE_BUNDLE_ROOT environment variable, so a request chooses neither.
type updateAdapter struct {
	dataDir, installed, root string
	db                       *store.DB
	logf                     func(string, ...any)
	mu                       sync.Mutex
}

// config is the update configuration of one step.
func (u *updateAdapter) config(force bool) hostupdate.Config {
	cfg := hostupdate.Config{Installed: u.installed, Force: force, DataDir: u.dataDir, Logf: u.logf}
	if fi, err := os.Stat(filepath.Join(u.dataDir, store.DBFile)); err == nil {
		cfg.DatabaseBytes = fi.Size()
	}
	return cfg
}

// begin takes the one-step-at-a-time lock and resolves the install root.
func (u *updateAdapter) begin(needRoot bool) (root string, err error) {
	if !u.mu.TryLock() {
		return "", api.ErrUpdateBusy
	}
	if !needRoot {
		return "", nil
	}
	if root, err = u.guardRoot(); err != nil {
		u.mu.Unlock()
		return "", err
	}
	return root, nil
}

// guardRoot returns the install root as an absolute path. It refuses an unset root, the data dir or anything inside it,
// and any folder that holds agent data files.
func (u *updateAdapter) guardRoot() (string, error) {
	if strings.TrimSpace(u.root) == "" {
		return "", api.ErrUpdateNoLauncher
	}
	abs, err := filepath.Abs(u.root)
	if err != nil {
		return "", err
	}
	data, err := filepath.Abs(u.dataDir)
	if err != nil {
		return "", err
	}
	if rel, err := filepath.Rel(data, abs); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("update root %s is the data dir or inside it: %w", abs, api.ErrUpdateNoLauncher)
	}
	for _, name := range liveDataMarkers {
		if _, err := os.Lstat(filepath.Join(abs, name)); err == nil {
			return "", fmt.Errorf("update root %s holds %s: %w", abs, name, api.ErrUpdateNoLauncher)
		}
	}
	return abs, nil
}

// Check asks the signed manifest for the newest release for this platform.
func (u *updateAdapter) Check(ctx context.Context) (api.UpdateInfo, error) {
	if _, err := u.begin(false); err != nil {
		return api.UpdateInfo{}, err
	}
	defer u.mu.Unlock()
	plan, err := hostupdate.Check(ctx, u.config(false))
	if err != nil {
		return api.UpdateInfo{}, err
	}
	return api.UpdateInfo{Installed: u.installed, Available: plan.Newer, Version: plan.Release.Version,
		Released: plan.Release.Released.Unix(), Size: plan.Bundle.Size}, nil
}

// Stage downloads and verifies the release, runs the trial migration on a snapshot copy and raises the client floor.
func (u *updateAdapter) Stage(ctx context.Context, force bool) (api.UpdateStaged, error) {
	root, err := u.begin(true)
	if err != nil {
		return api.UpdateStaged{}, err
	}
	defer u.mu.Unlock()
	cfg := u.config(force)
	cfg.Root = root
	cfg.Trial = upgrade.TrialFunc(u.dataDir, "", 0, u.logf)
	res, err := hostupdate.Stage(ctx, cfg)
	if err != nil {
		return api.UpdateStaged{}, err
	}
	return api.UpdateStaged{Version: res.Version, AlreadyStaged: res.AlreadyStaged, TrialRan: res.TrialRan,
		MinClientAPI: res.Plan.Release.MinClientAPI}, nil
}

// Apply records a staged, newer version as pending after a snapshot of the data, to start on the next restart.
func (u *updateAdapter) Apply(ctx context.Context, version string, force bool) (api.UpdateApplied, error) {
	root, err := u.begin(true)
	if err != nil {
		return api.UpdateApplied{}, err
	}
	defer u.mu.Unlock()
	if !launcher.ValidVersion(version) {
		return api.UpdateApplied{}, api.ErrUpdateRefused
	}
	if cmp, err := hostupdate.CompareVersions(version, u.installed); err != nil || cmp <= 0 {
		return api.UpdateApplied{}, api.ErrUpdateRefused
	}
	opt := upgrade.ApplyOptions{Root: root, DataDir: u.dataDir, Version: version, AgentVersion: u.installed, Logf: u.logf}
	if !force {
		opt.Idle = upgrade.StoreIdle(u.db)
	}
	if err := upgrade.Apply(ctx, opt); err != nil {
		if errors.Is(err, upgrade.ErrBusy) {
			return api.UpdateApplied{}, api.ErrTransfersBusy
		}
		return api.UpdateApplied{}, err
	}
	return api.UpdateApplied{Version: version, Pending: true, RestartRequired: true}, nil
}
