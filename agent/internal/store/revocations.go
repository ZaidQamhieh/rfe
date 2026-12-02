package store

import (
	"fmt"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/revlog"
)

// RevocationsLogFile is the append-only log of revoked and removed devices, kept beside the database.
const RevocationsLogFile = revlog.LogFile

// Revocation kinds written to the log.
const (
	RevocationRevoke = revlog.KindRevoke // the device row stays, marked revoked
	RevocationRemove = revlog.KindRemove // the device row was deleted
)

// Revocation is one line of the revocation log.
type Revocation = revlog.Entry

// AppendRevocation adds one line to dir/revocations.log.
func AppendRevocation(dir, deviceID, kind string, at time.Time) error {
	return revlog.Append(dir, deviceID, kind, at)
}

// beginRevocationLog starts the revocation-log record of one transaction; see revlog.Begin. A write that logs
// nothing (a replay) passes false and gets a Tx that writes no line.
func (s *DB) beginRevocationLog(writes bool) (*revlog.Tx, error) {
	if !writes {
		return revlog.Begin("")
	}
	return revlog.Begin(s.dir)
}

// ReadRevocations parses the log at path.
func ReadRevocations(path string) ([]Revocation, error) { return revlog.Read(path) }

// ReplayRevocation re-applies one logged revocation in a transaction without writing a new log line;
// a device already revoked or gone is left unchanged.
func (s *DB) ReplayRevocation(deviceID, kind string) error {
	switch kind {
	case RevocationRevoke:
		return s.endDevice(deviceID, `UPDATE devices SET revoked=1, revoked_by_owner=1 WHERE id=?`, "")
	case RevocationRemove:
		return s.endDevice(deviceID, `DELETE FROM devices WHERE id=?`, "")
	}
	return fmt.Errorf("unknown revocation kind %q", kind)
}
