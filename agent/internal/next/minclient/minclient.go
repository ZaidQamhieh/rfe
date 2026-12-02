// Package minclient keeps the minimum client apiVersion: the lowest client protocol revision this agent still serves.
// The floor is the largest of the compiled-in value, the floor file in the data dir and the number a verified release manifest asks for. Nothing here lowers it.
package minclient

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/durable"
)

const (
	// File is the floor's file name inside a data dir.
	File = "min-client.json"
	// Compiled is the floor built into this binary; 1 refuses no client.
	Compiled = 1
	// MaxFloor is the largest floor accepted from disk or a manifest.
	MaxFloor = 1 << 20

	maxFileBytes   = 1 << 10
	fileMode       = 0o600
	lockSuffix     = ".lock"
	lockStaleAfter = 30 * time.Second
	lockPoll       = 10 * time.Millisecond
)

// lockWait is how long a writer waits for the lock.
var lockWait = 5 * time.Second

// ErrCorrupt means the floor file exists but is not a valid floor.
var ErrCorrupt = errors.New("min-client.json is not a valid minimum client apiVersion")

// ErrLockBusy means another process held the floor's write lock for longer than the wait.
var ErrLockBusy = errors.New("min-client.json is being written by another process")

// record is the JSON stored in the file.
type record struct {
	MinClientAPIVersion int `json:"minClientApiVersion"`
}

// Read returns the number stored in the floor file in dir, or 0 when the file does not exist. It returns ErrCorrupt for a symbolic link, a directory, an oversized file, bad JSON or a number outside 1 to the maximum floor.
func Read(dir string) (int, error) {
	path := filepath.Join(dir, File)
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if !info.Mode().IsRegular() {
		return 0, fmt.Errorf("%w: %s is not a regular file", ErrCorrupt, path)
	}
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, maxFileBytes+1))
	if err != nil {
		return 0, err
	}
	if len(raw) > maxFileBytes {
		return 0, fmt.Errorf("%w: %s is larger than %d bytes", ErrCorrupt, path, maxFileBytes)
	}
	var r record
	if err := json.Unmarshal(raw, &r); err != nil {
		return 0, fmt.Errorf("%w: %v", ErrCorrupt, err)
	}
	if r.MinClientAPIVersion < 1 || r.MinClientAPIVersion > MaxFloor {
		return 0, fmt.Errorf("%w: value %d", ErrCorrupt, r.MinClientAPIVersion)
	}
	return r.MinClientAPIVersion, nil
}

// Effective returns the larger of Compiled and the floor stored in dir.
func Effective(dir string) (int, error) {
	n, err := Read(dir)
	if err != nil {
		return 0, err
	}
	return max(Compiled, n), nil
}

// Raise makes the floor in dir at least v and returns the floor now in force. A v of 0 or less, or one already covered, writes nothing; a v above the maximum floor is refused. It re-reads the floor under a lock before writing.
func Raise(dir string, v int) (int, error) {
	if v > MaxFloor {
		return 0, fmt.Errorf("minimum client apiVersion %d is above the limit %d", v, MaxFloor)
	}
	cur, err := Effective(dir)
	if err != nil {
		return 0, err
	}
	if v <= cur {
		return cur, nil
	}
	unlock, err := lockFile(filepath.Join(dir, File+lockSuffix))
	if err != nil {
		return 0, err
	}
	defer unlock()
	cur, err = Effective(dir)
	if err != nil {
		return 0, err
	}
	if v <= cur {
		return cur, nil
	}
	if err := write(dir, v); err != nil {
		return 0, err
	}
	return v, nil
}

// CopyHighest stores in dstDir the highest floor found in srcDir, dstDir and this binary, and returns it. A missing source counts as none; a corrupt file in either dir is an error.
func CopyHighest(srcDir, dstDir string) (int, error) {
	src, err := Effective(srcDir)
	if err != nil {
		return 0, err
	}
	dst, err := Effective(dstDir)
	if err != nil {
		return 0, err
	}
	v := max(src, dst)
	if err := Pin(dstDir, v); err != nil {
		return 0, err
	}
	return v, nil
}

// Pin writes v into the floor file in dir when the file is missing or holds a lower floor.
func Pin(dir string, v int) error {
	n, err := Read(dir)
	if err != nil {
		return err
	}
	if n >= v {
		return nil
	}
	_, err = raiseExact(dir, v)
	return err
}

// raiseExact makes the floor in dir at least v and returns the floor now in force, writing v even when it equals Compiled.
func raiseExact(dir string, v int) (int, error) {
	unlock, err := lockFile(filepath.Join(dir, File+lockSuffix))
	if err != nil {
		return 0, err
	}
	defer unlock()
	n, err := Read(dir)
	if err != nil {
		return 0, err
	}
	if n >= v {
		return n, nil
	}
	if err := write(dir, v); err != nil {
		return 0, err
	}
	return v, nil
}

// write stores v through a temporary file in dir, fsyncs it and renames it over the old file.
func write(dir string, v int) error {
	raw, err := json.Marshal(record{MinClientAPIVersion: v})
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, File+".tmp*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	fail := func(err error) error {
		tmp.Close()
		os.Remove(name)
		return err
	}
	if _, err := tmp.Write(append(raw, '\n')); err != nil {
		return fail(err)
	}
	if err := tmp.Chmod(fileMode); err != nil {
		return fail(err)
	}
	if err := tmp.Sync(); err != nil {
		return fail(err)
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return err
	}
	if err := os.Rename(name, filepath.Join(dir, File)); err != nil {
		os.Remove(name)
		return err
	}
	return durable.SyncDir(dir)
}

// errLockHeld is returned by a lock attempt that found the lock taken.
var errLockHeld = errors.New("lock is held")

// waitForLock calls try until it returns a release function or an error. A held lock is retried after lockPoll.
// Every attempt is bounded by lockWait: once it has passed, waitForLock gives up with ErrLockBusy.
func waitForLock(try func() (func(), error)) (func(), error) {
	deadline := time.Now().Add(lockWait)
	for {
		release, err := try()
		if err == nil && release != nil {
			return release, nil
		}
		if err != nil && err != errLockHeld {
			return nil, err
		}
		if time.Now().After(deadline) {
			return nil, ErrLockBusy
		}
		if err == errLockHeld {
			time.Sleep(lockPoll)
		}
	}
}

// lockExcl takes the write lock by creating path exclusively and returns the function that releases it.
// A lock file older than the stale age is removed only while it is still the file seen to be old, so a fresh lock is never removed.
// Release removes the file only when it is still the one this call created. It gives up after the wait limit.
func lockExcl(path string) (func(), error) {
	return waitForLock(func() (func(), error) {
		f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, fileMode)
		if err == nil {
			mine, serr := f.Stat()
			f.Close()
			if serr != nil {
				os.Remove(path)
				return nil, serr
			}
			return func() {
				if now, err := os.Lstat(path); err == nil && os.SameFile(mine, now) {
					os.Remove(path)
				}
			}, nil
		}
		if !errors.Is(err, fs.ErrExist) {
			return nil, err
		}
		if aged, serr := os.Lstat(path); serr == nil && time.Since(aged.ModTime()) > lockStaleAfter {
			if again, aerr := os.Lstat(path); aerr == nil && os.SameFile(aged, again) {
				if rerr := os.Remove(path); rerr != nil {
					return nil, errLockHeld
				}
			}
			return nil, nil
		}
		return nil, errLockHeld
	})
}

// Floor is a daemon's live view of the floor in its data dir. It never reports less than it has already reported,
// even when the file is replaced by an older one or becomes unreadable.
type Floor struct {
	dir     string
	mu      sync.Mutex
	top     int
	checked time.Time // when the file was last read
}

// cacheFor is how long a cached floor is reused before the file is read again.
var cacheFor = time.Second

// Open reads the floor in dir; a corrupt file is an error.
func Open(dir string) (*Floor, error) {
	n, err := Effective(dir)
	if err != nil {
		return nil, err
	}
	return &Floor{dir: dir, top: n}, nil
}

// Get returns the floor now in force: the largest of the earlier answer, Compiled and the file as it is now. An unreadable file leaves the earlier answer.
func (f *Floor) Get() int {
	n, err := Effective(f.dir)
	f.mu.Lock()
	defer f.mu.Unlock()
	if err == nil && n > f.top {
		f.top = n
	}
	return f.top
}

// Cached returns the floor in force, re-reading the file at most once per cache interval.
func (f *Floor) Cached() int {
	f.mu.Lock()
	if !f.checked.IsZero() && time.Since(f.checked) < cacheFor {
		top := f.top
		f.mu.Unlock()
		return top
	}
	f.mu.Unlock()
	n := f.Get()
	f.mu.Lock()
	f.checked = time.Now()
	f.mu.Unlock()
	return n
}

// Refusal returns which side must update when a client speaking clientAPI meets an agent speaking agentAPI under floor: "" when the client may proceed, "client" when it is below the floor, and "agent" when the client is newer than the agent.
func Refusal(clientAPI, agentAPI, floor int) string {
	switch {
	case clientAPI < floor:
		return "client"
	case clientAPI > agentAPI:
		return "agent"
	}
	return ""
}
