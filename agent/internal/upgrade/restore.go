// Package upgrade switches the agent to a staged version, rolls back to an older one, restores a pre-migration
// snapshot and trial-runs a staged bundle.
package upgrade

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/backup"
	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
	"github.com/ZaidQamhieh/rfe/agent/internal/revlog"
)

// DefaultBackupSubdir is the subfolder of a data dir that holds its backups.
const DefaultBackupSubdir = "backups"

// ErrNoSnapshot means there is no premigration snapshot to restore.
var ErrNoSnapshot = errors.New("no premigration snapshot found")

// RestoreOptions holds the data dir, backup dir, validation hook and clock for a restore.
type RestoreOptions struct {
	// DataDir is the live data directory that is replaced (by rename; it is kept under a new name).
	DataDir string
	// BackupDir holds the snapshots; default <DataDir>/backups.
	BackupDir string
	// Validate checks the restored directory before it is swapped in; an error aborts and removes it.
	Validate func(restoredDir string) error
	// Now is the clock for the directory names (default time.Now).
	Now func() time.Time
}

// RestoreResult holds the snapshot used, the kept old data dir and the number of revocations re-applied.
type RestoreResult struct {
	Archive     string // the snapshot used
	OldDir      string // the previous data dir, kept untouched under this name
	Revocations int    // devices revoked after the snapshot whose revocation was re-applied
}

// renameDir renames a directory; it defaults to os.Rename.
var renameDir = os.Rename

// putBack moves oldDir back to data after a failed swap.
// It removes an empty directory at data first; otherwise the original error is returned.
func putBack(oldDir, data string) error {
	err := renameDir(oldDir, data)
	if err == nil {
		return nil
	}
	if info, serr := os.Lstat(data); serr == nil && info.IsDir() && os.Remove(data) == nil {
		return renameDir(oldDir, data)
	}
	return err
}

// RestoreSnapshot swaps DataDir for its newest premigration snapshot, keeping the old directory under a ".before-restore-<time>" name.
// It takes the data-dir lock without waiting and fails if another process holds it.
func RestoreSnapshot(opt RestoreOptions) (*RestoreResult, error) {
	data, err := filepath.Abs(opt.DataDir)
	if err != nil {
		return nil, err
	}
	lock, err := datalock.TryAcquire(data, datalock.Options{})
	if err != nil {
		return nil, err
	}
	defer lock.Close()
	backups := opt.BackupDir
	if backups == "" {
		backups = filepath.Join(data, DefaultBackupSubdir)
	}
	archive, err := backup.Newest(backups, backup.LabelPremigration)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("%w in %s", ErrNoSnapshot, backups)
		}
		return nil, err
	}
	now := opt.Now
	if now == nil {
		now = time.Now
	}
	stamp := now().UTC().Format("20060102T150405Z")
	newDir, oldDir := data+".restored-"+stamp, data+".before-restore-"+stamp
	for _, p := range []string{newDir, oldDir} {
		if _, err := os.Lstat(p); err == nil {
			return nil, fmt.Errorf("%s already exists; refusing to overwrite it", p)
		}
	}
	_, n, err := backup.RestoreWithRevocations(archive, newDir, filepath.Join(data, revlog.LogFile))
	if err != nil {
		os.RemoveAll(newDir)
		return nil, fmt.Errorf("restore %s: %w", archive, err)
	}
	if opt.Validate != nil {
		if err := opt.Validate(newDir); err != nil {
			os.RemoveAll(newDir)
			return nil, fmt.Errorf("restored snapshot %s failed validation: %w", archive, err)
		}
	}
	if runtime.GOOS == "windows" {
		// On Windows an open file blocks renaming its directory, so the lock is released before the swap;
		// elsewhere the lock file moves with the directory.
		if err := lock.Close(); err != nil {
			os.RemoveAll(newDir)
			return nil, fmt.Errorf("release the data dir lock before the swap: %w", err)
		}
	}
	if err := renameDir(data, oldDir); err != nil {
		os.RemoveAll(newDir)
		return nil, fmt.Errorf("move the old data dir aside: %w", err)
	}
	if err := renameDir(newDir, data); err != nil {
		if rerr := putBack(oldDir, data); rerr != nil {
			return nil, fmt.Errorf("swap failed (%v) and the old data dir could not be put back: %w; it is at %s, the restored copy at %s", err, rerr, oldDir, newDir)
		}
		os.RemoveAll(newDir)
		return nil, fmt.Errorf("move the restored data dir into place: %w", err)
	}
	return &RestoreResult{Archive: archive, OldDir: oldDir, Revocations: n}, nil
}
