// Package datalock holds an exclusive lock on an agent data directory, so only one process writes to it at a time.
//
// The lock is released by the operating system when its holder exits, and the lock file is never deleted.
// Network file systems are refused where they can be detected.
package datalock

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// FileName is the lock file inside a data directory.
const FileName = ".rfe-data.lock"

const (
	// DefaultWait is how long a waiting lock request waits for a held lock when its wait is zero.
	DefaultWait = 10 * time.Second
	// pollInterval is how often a waiting lock request retries.
	pollInterval = 50 * time.Millisecond
	// lockFileMode keeps the lock file private to the owner.
	lockFileMode os.FileMode = 0o600
	// defaultDirMode is the mode of a data directory the lock creates.
	defaultDirMode os.FileMode = 0o700
	// maxHolderBytes bounds how much of the lock file is read.
	maxHolderBytes = 32
)

var (
	// ErrLocked means the data directory lock is held by another holder.
	ErrLocked = errors.New("data dir is locked by another process")
	// ErrNetworkFS means the data directory is on a network file system, where the lock cannot be relied on.
	ErrNetworkFS = errors.New("data dir is on a network file system")
	// errWouldBlock is returned when the lock is held by another holder.
	errWouldBlock = errors.New("lock would block")
)

// Options sets the wait and directory creation for a lock request.
type Options struct {
	// Wait is how long to wait for a held lock; zero uses the default wait. A non-waiting request ignores it.
	Wait time.Duration
	// CreateDir creates a missing data directory using DirMode; otherwise a missing directory is an error.
	CreateDir bool
	// DirMode is the mode of a created data directory; zero means 0700.
	DirMode os.FileMode
}

// Lock is a held lock on a data directory.
type Lock struct {
	path string
	key  string
	f    *os.File
	once sync.Once
	err  error
}

// held maps each lock file path this process holds to its Lock, and refuses a second lock on the same file at once.
var (
	heldMu sync.Mutex
	held   = map[string]*Lock{}
)

// maxReplaced bounds how often the lock file is reopened after its path changes while waiting.
const maxReplaced = 5

// retryDelay is the pause before a non-waiting lock request retries.
const retryDelay = 20 * time.Millisecond

// Acquire takes the exclusive lock of dataDir, polling every 50 ms for up to opts.Wait (default 10 seconds) while another holder has it.
// A timeout returns an error that reports the lock as held. Only the data directory itself may be created before the lock is held; the lock file and its contents are not touched.
func Acquire(dataDir string, opts Options) (*Lock, error) {
	wait := opts.Wait
	if wait <= 0 {
		wait = DefaultWait
	}
	return acquire(dataDir, opts, wait)
}

// TryAcquire takes the exclusive lock of dataDir without waiting.
// It tries twice, 20 ms apart, and a held lock fails with an error that reports the lock as held.
func TryAcquire(dataDir string, opts Options) (*Lock, error) {
	l, err := acquire(dataDir, opts, 0)
	if errors.Is(err, ErrLocked) {
		time.Sleep(retryDelay)
		return acquire(dataDir, opts, 0)
	}
	return l, err
}

// Held reports whether the lock of dataDir is held by this process or another.
// It creates nothing, and a missing directory is not held.
func Held(dataDir string) (bool, error) {
	dir, err := resolveDir(dataDir)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	path := filepath.Join(dir, FileName)
	heldMu.Lock()
	_, mine := held[path]
	heldMu.Unlock()
	if mine {
		return true, nil
	}
	f, err := openLockFile(path, false)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer f.Close()
	switch err := tryLockFile(f, false); {
	case err == nil:
		return false, unlockFile(f)
	case errors.Is(err, errWouldBlock):
		return true, nil
	default:
		return false, err
	}
}

// Path is the lock file.
func (l *Lock) Path() string { return l.path }

// Close releases the lock. The lock file stays. It is safe to call twice; later calls return the first result.
func (l *Lock) Close() error {
	if l == nil {
		return nil
	}
	l.once.Do(func() {
		l.err = errors.Join(unlockFile(l.f), l.f.Close())
		heldMu.Lock()
		delete(held, l.key)
		heldMu.Unlock()
	})
	return l.err
}

// resolveDir returns the absolute data directory with its symlinks resolved.
// A missing directory is returned as an error that wraps fs.ErrNotExist.
func resolveDir(dataDir string) (string, error) {
	abs, err := filepath.Abs(dataDir)
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(abs)
}

// acquire takes the exclusive lock of dataDir, polling for up to wait; zero means one attempt.
func acquire(dataDir string, opts Options, wait time.Duration) (*Lock, error) {
	if opts.CreateDir {
		mode := opts.DirMode
		if mode == 0 {
			mode = defaultDirMode
		}
		if err := os.MkdirAll(dataDir, mode); err != nil {
			return nil, fmt.Errorf("data dir: %w", err)
		}
	}
	dir, err := resolveDir(dataDir)
	if err != nil {
		return nil, fmt.Errorf("data dir: %w", err)
	}
	if err := checkLocalFS(dir); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, FileName)

	l := &Lock{path: path, key: path}
	heldMu.Lock()
	if _, ok := held[path]; ok {
		heldMu.Unlock()
		return nil, fmt.Errorf("%w: %s is already held by this process", ErrLocked, path)
	}
	held[path] = l
	heldMu.Unlock()
	release := func() {
		heldMu.Lock()
		delete(held, path)
		heldMu.Unlock()
	}

	deadline := time.Now().Add(wait)
	replaced := 0
	var f *os.File
	for {
		if f == nil {
			if f, err = openLockFile(path, true); err != nil {
				release()
				return nil, fmt.Errorf("lock file: %w", err)
			}
		}
		err = tryLockFile(f, true)
		if err == nil {
			// Check that the lock file is still the one at its path.
			same, serr := sameLockFile(f, path)
			if serr != nil {
				f.Close()
				release()
				return nil, fmt.Errorf("lock file: %w", serr)
			}
			if same {
				break
			}
			f.Close()
			f = nil
			if replaced++; replaced > maxReplaced {
				release()
				return nil, fmt.Errorf("%w: %s kept being replaced while locking it", ErrLocked, path)
			}
			continue
		}
		remaining := time.Until(deadline)
		if !errors.Is(err, errWouldBlock) || remaining <= 0 {
			holder := holderOf(f)
			f.Close()
			release()
			if errors.Is(err, errWouldBlock) {
				return nil, fmt.Errorf("%w: %s%s", ErrLocked, path, holder)
			}
			return nil, fmt.Errorf("lock %s: %w", path, err)
		}
		time.Sleep(min(pollInterval, remaining))
	}
	l.f = f
	writeHolder(f)
	return l, nil
}

// sameLockFile reports whether path still names the file f has open.
// It returns an error when f has more than one hard link.
func sameLockFile(f *os.File, path string) (bool, error) {
	cur, err := openLockFile(path, false)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer cur.Close()
	a, err := identityOf(f)
	if err != nil {
		return false, err
	}
	b, err := identityOf(cur)
	if err != nil {
		return false, err
	}
	if a.links > 1 {
		return false, fmt.Errorf("%s has %d hard links; refusing to use it as a lock file", path, a.links)
	}
	return a.id == b.id, nil
}

// fileIdentity names an open file independently of its path: id is equal for two handles of one file; links is its
// hard link count.
type fileIdentity struct {
	id    [2]uint64
	links uint64
}

// writeHolder writes this process's pid into the lock file, replacing its contents.
// A failed write is ignored.
func writeHolder(f *os.File) {
	if f.Truncate(0) == nil {
		f.WriteAt([]byte(strconv.Itoa(os.Getpid())+"\n"), 0)
	}
}

// holderOf returns a note with the pid recorded in the lock file,
// or "" when the file is empty or unreadable.
func holderOf(f *os.File) string {
	buf := make([]byte, maxHolderBytes)
	n, _ := f.ReadAt(buf, 0)
	pid, err := strconv.Atoi(strings.TrimSpace(string(buf[:n])))
	if err != nil || pid <= 0 {
		return ""
	}
	return fmt.Sprintf(" (held by pid %d, as last written; not verified)", pid)
}
