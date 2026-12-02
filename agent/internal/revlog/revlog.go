// Package revlog reads and appends the append-only revocation log kept beside the agent databases.
package revlog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// LogFile is the log's file name in the data directory.
const LogFile = "revocations.log"

// Entry kinds written to the log.
const (
	KindRevoke = "revoke" // the device row stays, marked revoked
	KindRemove = "remove" // the device row was deleted
)

// Entry is one line of the revocation log.
type Entry struct {
	DeviceID string    `json:"device_id"`
	Time     time.Time `json:"time"`
	Kind     string    `json:"kind"`
}

// logMu serialises appends within this process; O_APPEND keeps appends from other processes from interleaving within a line.
var logMu sync.Mutex

// Append adds one JSON line to dir/revocations.log and fsyncs it. The file is created 0600,
// and a torn final line is repaired first so the new line starts on its own line.
func Append(dir, deviceID, kind string, at time.Time) error {
	line, err := json.Marshal(Entry{DeviceID: deviceID, Time: at.UTC(), Kind: kind})
	if err != nil {
		return err
	}
	line = append(line, '\n')
	logMu.Lock()
	defer logMu.Unlock()
	f, err := os.OpenFile(filepath.Join(dir, LogFile), os.O_APPEND|os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	if err := repairTornTail(f); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(line); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// Tx writes revocation-log lines for one database transaction. Begin takes the process-wide revocation lock,
// and Rollback releases it, so a Tx must always be rolled back (deferred right after Begin). Rollback takes back
// the lines the transaction appended unless Committed was called first.
type Tx struct {
	dir       string
	mark      int64
	appended  bool
	committed bool
	locked    bool
}

// txnMu is held from the start of a transaction until it is rolled back, so a locked read sees only whole transactions.
var txnMu sync.Mutex

// LockRevocations waits until no revocation transaction is open, then keeps new ones out until the lock is released.
func LockRevocations() { txnMu.Lock() }

// UnlockRevocations releases the revocation lock.
func UnlockRevocations() { txnMu.Unlock() }

// Begin records where the log ends, after repairing a torn final line, so that Rollback can cut back to it.
// An empty dir gives a Tx that writes nothing.
func Begin(dir string) (*Tx, error) {
	txnMu.Lock()
	t, err := openTx(dir)
	if err != nil {
		txnMu.Unlock()
		return nil, err
	}
	t.locked = true
	// The lock passes to the Tx on purpose: Rollback releases it, so this return keeps it held.
	// nosemgrep: trailofbits.go.missing-unlock-before-return.missing-unlock-before-return
	return t, nil
}

// openTx opens the log for a transaction without taking the revocation lock.
func openTx(dir string) (*Tx, error) {
	if dir == "" {
		return &Tx{}, nil
	}
	logMu.Lock()
	defer logMu.Unlock()
	f, err := os.OpenFile(filepath.Join(dir, LogFile), os.O_RDWR, 0o600)
	if errors.Is(err, fs.ErrNotExist) {
		return &Tx{dir: dir}, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if err := repairTornTail(f); err != nil {
		return nil, err
	}
	fi, err := f.Stat()
	if err != nil {
		return nil, err
	}
	return &Tx{dir: dir, mark: fi.Size()}, nil
}

// Append adds a line for the transaction, stamped with the current time. It writes nothing for an empty dir.
func (t *Tx) Append(kind, deviceID string) error {
	if t.dir == "" {
		return nil
	}
	t.appended = true
	return Append(t.dir, deviceID, kind, time.Now())
}

// Committed keeps the transaction's lines; call it once the transaction has committed.
func (t *Tx) Committed() { t.committed = true }

// release ends the transaction's hold on the revocation lock; it is safe to call more than once.
func (t *Tx) release() {
	if t.locked {
		t.locked = false
		txnMu.Unlock()
	}
}

// Rollback takes back the lines the transaction appended unless Committed was called. It runs when the
// transaction is abandoned, so a failure to cut the log is logged rather than returned.
func (t *Tx) Rollback() {
	defer t.release()
	if t.committed || !t.appended {
		return
	}
	logMu.Lock()
	defer logMu.Unlock()
	if err := os.Truncate(filepath.Join(t.dir, LogFile), t.mark); err != nil {
		log.Printf("revlog: could not take back a failed transaction's lines in %s: %v", LogFile, err)
	}
}

// repairTornTail makes f end on a line boundary: a complete last line gets its newline,
// and an incomplete fragment is truncated away.
func repairTornTail(f *os.File) error {
	raw, err := io.ReadAll(f)
	if err != nil {
		return err
	}
	if len(raw) == 0 || raw[len(raw)-1] == '\n' {
		return nil
	}
	start := bytes.LastIndexByte(raw, '\n') + 1
	if validLine(raw[start:]) {
		_, err := f.Write([]byte{'\n'})
		return err
	}
	return f.Truncate(int64(start))
}

// validLine reports whether line is one complete, well-formed log entry.
func validLine(line []byte) bool {
	var r Entry
	if err := json.Unmarshal(bytes.TrimSpace(line), &r); err != nil {
		return false
	}
	return r.DeviceID != "" && (r.Kind == KindRevoke || r.Kind == KindRemove)
}

// Read parses the log at path. A missing file is an empty log. A torn final line (a crash
// mid-append) is ignored; a malformed line anywhere else is an error rather than being skipped.
func Read(path string) ([]Entry, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	lines := bytes.Split(raw, []byte("\n"))
	var out []Entry
	for i, line := range lines {
		line = bytes.TrimSpace(line)
		if len(line) == 0 {
			continue
		}
		var r Entry
		if err := json.Unmarshal(line, &r); err != nil || r.DeviceID == "" || (r.Kind != KindRevoke && r.Kind != KindRemove) {
			if i == len(lines)-1 { // no trailing newline: the append was cut short
				break
			}
			return nil, fmt.Errorf("%s line %d is malformed", path, i+1)
		}
		out = append(out, r)
	}
	return out, nil
}
