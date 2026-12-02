package store

import (
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// DBFile is the database's file name in the data directory.
const DBFile = "agent-v3.db"

// ReadSchemaState returns the user_version and min_compatible of the database in dir, opened read-only and never migrated.
// min_compatible equals user_version unless a migration recorded a lower value; a missing database is an error.
func ReadSchemaState(dir string) (userVersion, minCompatible int, err error) {
	path := filepath.Join(dir, DBFile)
	if _, err := os.Stat(path); err != nil {
		return 0, 0, fmt.Errorf("agent database: %w", err)
	}
	p := filepath.ToSlash(path)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	u := url.URL{Scheme: "file", Path: p, RawQuery: "mode=ro"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return 0, 0, fmt.Errorf("open db read-only: %w", err)
	}
	defer db.Close()
	if err := db.QueryRow("PRAGMA user_version").Scan(&userVersion); err != nil {
		return 0, 0, fmt.Errorf("read schema version: %w", err)
	}
	var raw string
	switch err := db.QueryRow("SELECT value FROM meta WHERE key = 'min_compatible'").Scan(&raw); {
	case err == sql.ErrNoRows:
		return userVersion, userVersion, nil
	case err != nil:
		return 0, 0, fmt.Errorf("read min_compatible: %w", err)
	}
	if _, err := fmt.Sscanf(raw, "%d", &minCompatible); err != nil {
		return 0, 0, fmt.Errorf("min_compatible %q is not a number", raw)
	}
	return userVersion, minCompatible, nil
}
