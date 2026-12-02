package backup

import (
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/revlog"
)

// stampAndSnapshot returns the archive time and writes a database snapshot into staging, with no revocation transaction open in between.
func stampAndSnapshot(dataDir, staging string, now func() time.Time) (time.Time, string, error) {
	revlog.LockRevocations()
	defer revlog.UnlockRevocations()
	created := now().UTC()
	dbPath, err := Snapshot(dataDir, staging)
	return created, dbPath, err
}
