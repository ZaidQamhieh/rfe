// Package store is the agent's SQLite database layer: accounts, paired devices, share links, upload sessions, audit log and settings.
// Tokens are stored only as SHA-256 hashes; the package does no HTTP or filesystem access beyond the database file.
package store

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync/atomic"

	_ "modernc.org/sqlite" // pure-Go SQLite driver, the same one the old store uses
)

// SchemaVersion is the PRAGMA user_version this code writes and understands.
const SchemaVersion = 1

// busyTimeoutMs is how long a write waits for a lock held by another process.
const busyTimeoutMs = 5000

// Device origins: how a device was paired. The login and register origins are admin origins that need an account.
const (
	OriginCode     = "code"
	OriginApprove  = "approve"
	OriginLogin    = "login"
	OriginRegister = "register"
)

// Upload session statuses allowed by the schema.
const (
	UploadOpen      = "open"
	UploadCompleted = "completed"
	UploadFailed    = "failed"
)

// ErrNewerSchema is returned for a database file written by a newer agent.
var ErrNewerSchema = errors.New("agent-v3.db was written by a newer agent")

// DB wraps the SQLite connection.
type DB struct {
	db *sql.DB
	// dir is the data directory the revocation log lives in; empty for an in-memory database.
	dir string
	// auditActionHook, when set, runs after each audit entry is stored.
	auditActionHook atomic.Pointer[func(action string)]
}

// schemaSQL creates every table; device grant columns have no default.
const schemaSQL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
    username      TEXT PRIMARY KEY,
    password_hash TEXT NOT NULL,
    created       INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
    id           TEXT PRIMARY KEY,
    label        TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    origin       TEXT NOT NULL CHECK (origin IN ('code','approve','login','register')),
    username     TEXT REFERENCES users(username),
    client_id    TEXT NOT NULL,
    public_key   TEXT NOT NULL,
    created      INTEGER NOT NULL,
    last_seen    INTEGER NOT NULL,
    last_address TEXT NOT NULL,
    last_version TEXT NOT NULL,
    revoked      INTEGER NOT NULL,
    jail_root    TEXT NOT NULL,
    read_only    INTEGER NOT NULL,
    can_browse   INTEGER NOT NULL,
    can_download INTEGER NOT NULL,
    can_upload   INTEGER NOT NULL,
    can_modify   INTEGER NOT NULL,
    can_delete   INTEGER NOT NULL,
    can_share    INTEGER NOT NULL,
    view_apps    INTEGER NOT NULL,
    launch_apps  INTEGER NOT NULL,
    can_wake     INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_client_id ON devices(client_id) WHERE client_id <> '';
CREATE TABLE IF NOT EXISTS share_links (
    token_hash  TEXT PRIMARY KEY,
    path        TEXT NOT NULL,
    device_id   TEXT,
    created     INTEGER NOT NULL,
    expires     INTEGER NOT NULL,
    consumed_at INTEGER
);
CREATE TABLE IF NOT EXISTS share_events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash   TEXT NOT NULL,
    path         TEXT NOT NULL,
    minted_at    INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL,
    served_at    INTEGER,
    requester_ip TEXT
);
CREATE TABLE IF NOT EXISTS uploads (
    id           TEXT PRIMARY KEY,
    device_id    TEXT NOT NULL,
    target_path  TEXT NOT NULL,
    total_size   INTEGER NOT NULL,
    chunk_size   INTEGER NOT NULL,
    total_chunks INTEGER NOT NULL,
    sha256       TEXT NOT NULL,
    overwrite    INTEGER NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('open','completed','failed')),
    temp_name    TEXT NOT NULL,
    updated_at   INTEGER NOT NULL,
    terminal_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS upload_chunks (
    upload_id TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
    chunk_no  INTEGER NOT NULL,
    PRIMARY KEY (upload_id, chunk_no)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS audit_log (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    at     INTEGER NOT NULL,
    action TEXT NOT NULL,
    actor  TEXT NOT NULL,
    target TEXT NOT NULL,
    detail TEXT NOT NULL,
    class  TEXT NOT NULL DEFAULT 'owner' CHECK (class IN ('owner','device','anonymous'))
);
CREATE INDEX IF NOT EXISTS audit_log_class ON audit_log (class, id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS account_server (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS account_epoch (id INTEGER PRIMARY KEY CHECK (id = 1), epoch INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS trusted_account_server (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    name        TEXT NOT NULL,
    public_key  TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    created     INTEGER NOT NULL
);
`

// dsnFor builds the connection string for a database file with WAL, a busy timeout and enforced foreign keys.
// A path containing '?', '#' or '%' is passed as an escaped file: URI so the pragmas are kept.
func dsnFor(path string) string {
	dsnPath := path
	if strings.ContainsAny(path, "?#%") {
		dsnPath = "file:" + strings.NewReplacer("%", "%25", "?", "%3f", "#", "%23").Replace(path)
	}
	return dsnPath + fmt.Sprintf("?_pragma=journal_mode(WAL)&_pragma=busy_timeout(%d)&_pragma=foreign_keys(on)", busyTimeoutMs)
}

// dataDirOf returns the directory of a database file path, or "" for an in-memory or URI-style path.
func dataDirOf(path string) string {
	if path == "" || strings.HasPrefix(path, ":") || strings.HasPrefix(path, "file:") {
		return ""
	}
	return filepath.Dir(path)
}

// Open opens (or creates) the database file at path and makes sure the schema
// is there. A fresh file gets the schema and PRAGMA user_version=1 in one
// transaction; a file from a newer agent is refused.
func Open(path string) (*DB, error) {
	db, err := sql.Open("sqlite", dsnFor(path))
	if err != nil {
		return nil, fmt.Errorf("open db: %w", err)
	}
	db.SetMaxOpenConns(1) // SQLite WAL prefers a single writer
	s := &DB{db: db, dir: dataDirOf(path)}
	if err := s.ensureSchema(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

// ensureSchema creates the tables on a file whose user_version is 0.
func (s *DB) ensureSchema() error {
	v, err := s.UserVersion()
	if err != nil {
		return fmt.Errorf("read user_version: %w", err)
	}
	switch {
	case v > SchemaVersion:
		return fmt.Errorf("%w (schema %d, this build knows %d)", ErrNewerSchema, v, SchemaVersion)
	case v == SchemaVersion:
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(schemaSQL); err != nil {
		return fmt.Errorf("create schema: %w", err)
	}
	if _, err := tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", SchemaVersion)); err != nil {
		return fmt.Errorf("set user_version: %w", err)
	}
	return tx.Commit()
}

// Close closes the database.
func (s *DB) Close() error { return s.db.Close() }

// UserVersion returns the file's PRAGMA user_version.
func (s *DB) UserVersion() (int, error) {
	var v int
	err := s.db.QueryRow("PRAGMA user_version").Scan(&v)
	return v, err
}

// PrepareForCopy folds the write-ahead log into the main file and switches to the rollback journal.
func (s *DB) PrepareForCopy() error {
	if _, err := s.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		return fmt.Errorf("checkpoint: %w", err)
	}
	var mode string
	if err := s.db.QueryRow("PRAGMA journal_mode=DELETE").Scan(&mode); err != nil {
		return fmt.Errorf("journal_mode: %w", err)
	}
	return nil
}

// IntegrityProblems runs SQLite's integrity and foreign-key checks and
// returns one line per problem found (empty when the file is sound).
func (s *DB) IntegrityProblems() ([]string, error) {
	var out []string
	rows, err := s.db.Query("PRAGMA integrity_check")
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			rows.Close()
			return nil, err
		}
		if line != "ok" {
			out = append(out, "integrity_check: "+line)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	fk, err := s.db.Query("PRAGMA foreign_key_check")
	if err != nil {
		return nil, err
	}
	defer fk.Close()
	for fk.Next() {
		var table, parent string
		var rowid sql.NullInt64
		var idx int
		if err := fk.Scan(&table, &rowid, &parent, &idx); err != nil {
			return nil, err
		}
		out = append(out, fmt.Sprintf("foreign_key_check: %s row %d has no matching %s", table, rowid.Int64, parent))
	}
	return out, fk.Err()
}

// HashToken returns the lowercase hex SHA-256 of a bearer or share token.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// b2i is the 0/1 SQLite keeps for a bool.
func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

// nullStr maps "" to SQL NULL.
func nullStr(s string) any {
	if s == "" {
		return nil
	}
	return s
}
