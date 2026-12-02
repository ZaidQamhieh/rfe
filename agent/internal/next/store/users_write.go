package store

import (
	"database/sql"
	"errors"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/revlog"
)

// liveUserDeviceIDs lists the devices of username that are not revoked yet, so DeleteUser logs exactly the ones it ends.
func liveUserDeviceIDs(tx *sql.Tx, username string) ([]string, error) {
	rows, err := tx.Query(`SELECT id FROM devices WHERE username=? AND revoked=0`, username)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// Errors returned when an account cannot be deleted.
var (
	// ErrUserNotFound means no account has the given user name.
	ErrUserNotFound = errors.New("user not found")
	// ErrLastUser means the account is the only one left; deleting it would
	// leave no way to sign in with a password.
	ErrLastUser = errors.New("cannot delete the only remaining login account")
)

// CreateUser adds a login account with an already hashed password, failing if the name is taken.
func (s *DB) CreateUser(username, passwordHash string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var taken int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM users WHERE username=?`, username).Scan(&taken); err != nil {
		return err
	}
	if taken > 0 {
		return ErrUsernameTaken
	}
	if _, err := tx.Exec(`INSERT INTO users (username,password_hash,created) VALUES (?,?,?)`, username, passwordHash, time.Now().Unix()); err != nil {
		return err
	}
	return tx.Commit()
}

// DeleteUser removes a login account, revoking its devices and deleting the share links they minted,
// in one transaction. It fails for a missing or the last account and rolls back on any error.
func (s *DB) DeleteUser(username string) error {
	lg, err := s.beginRevocationLog(true)
	if err != nil {
		return err
	}
	defer lg.Rollback()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var exists int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM users WHERE username=?`, username).Scan(&exists); err != nil {
		return err
	}
	if exists == 0 {
		return ErrUserNotFound
	}
	var count int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return err
	}
	if count <= 1 {
		return ErrLastUser
	}
	if _, err := tx.Exec(`DELETE FROM share_links WHERE device_id IN (SELECT id FROM devices WHERE username=?)`, username); err != nil {
		return err
	}
	endedIDs, err := liveUserDeviceIDs(tx, username)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE devices SET revoked=1, username=NULL WHERE username=?`, username); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM users WHERE username=?`, username); err != nil {
		return err
	}
	if err := bumpAccountEpochTx(tx); err != nil { // sessions an account server vouched for end with the account
		return err
	}
	for _, id := range endedIDs {
		if err := lg.Append(revlog.KindRevoke, id); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		// The line stays only when the account is gone, so the commit landed, or when that cannot be checked.
		var n int
		if qerr := s.db.QueryRow(`SELECT COUNT(*) FROM users WHERE username=?`, username).Scan(&n); qerr != nil || n == 0 {
			lg.Committed()
		}
		return err
	}
	lg.Committed()
	return nil
}
