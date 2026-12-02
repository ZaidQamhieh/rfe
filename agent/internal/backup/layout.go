package backup

import (
	"github.com/ZaidQamhieh/rfe/agent/internal/revlog"
	"github.com/ZaidQamhieh/rfe/agent/internal/store"
)

// Replayer re-applies one logged revocation to a database.
type Replayer interface {
	ReplayRevocation(deviceID, kind string) error
	Close() error
}

// Layout holds the database file name and the function that opens it for revocation replay.
type Layout struct {
	DBFile string
	// Open opens the database in dir for replaying revocations.
	Open func(dir string) (Replayer, error)
}

var openDB = func(dir string) (Replayer, error) {
	db, err := store.Open(dir)
	if err != nil {
		return nil, err
	}
	return db, nil
}

// UseLayout sets the database file name and the function that opens it.
// It is not safe to call while a backup runs.
func UseLayout(l Layout) {
	DBMember = l.DBFile
	requiredMembers = []string{DBMember, CertMember, KeyMember}
	openDB = l.Open
}

// revocationsLog is the log's name in a data dir.
const revocationsLog = revlog.LogFile
