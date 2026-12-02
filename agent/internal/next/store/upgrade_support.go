package store

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"
	"time"
)

// activeUploadWindow is how recently an open upload must have received a chunk to count as running now.
const activeUploadWindow = 30 * time.Second

// SchemaState returns the open database's user_version and min_compatible.
func (s *DB) SchemaState() (userVersion, minCompatible int, err error) {
	if userVersion, err = s.UserVersion(); err != nil {
		return 0, 0, fmt.Errorf("read schema version: %w", err)
	}
	return userVersion, userVersion, nil
}

// IntegrityCheck runs PRAGMA integrity_check and returns nil only when SQLite reports the single row "ok".
func (s *DB) IntegrityCheck() error {
	rows, err := s.db.Query("PRAGMA integrity_check")
	if err != nil {
		return fmt.Errorf("integrity_check: %w", err)
	}
	defer rows.Close()
	var results []string
	for rows.Next() {
		var r string
		if err := rows.Scan(&r); err != nil {
			return fmt.Errorf("integrity_check: %w", err)
		}
		results = append(results, r)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("integrity_check: %w", err)
	}
	if len(results) != 1 || results[0] != "ok" {
		return fmt.Errorf("integrity_check reported: %s", strings.Join(results, "; "))
	}
	return nil
}

// CountActiveTransfers counts open uploads that received a chunk within the last 30 seconds.
func (s *DB) CountActiveTransfers() (int, error) {
	var n int
	err := s.db.QueryRow("SELECT COUNT(*) FROM uploads WHERE status = 'open' AND updated_at >= ?",
		time.Now().Add(-activeUploadWindow).Unix()).Scan(&n)
	return n, err
}

// TokenHashDigest returns a SHA-256 over each device's id and token hash and each share link's token hash in dir's database.
// The database is opened read-only and never migrated.
func TokenHashDigest(dir string) (string, error) {
	p := filepath.ToSlash(filepath.Join(dir, DBFile))
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	u := url.URL{Scheme: "file", Path: p, RawQuery: "mode=ro"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return "", fmt.Errorf("open database read-only: %w", err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	h := sha256.New()
	for _, q := range []struct{ label, query string }{
		{"devices", "SELECT id, token_hash FROM devices ORDER BY id"},
		{"share_links", "SELECT token_hash FROM share_links ORDER BY token_hash"},
	} {
		rows, err := db.Query(q.query)
		if err != nil {
			return "", fmt.Errorf("read %s: %w", q.label, err)
		}
		fmt.Fprintf(h, "%d:%s|", len(q.label), q.label)
		cols, _ := rows.Columns()
		for rows.Next() {
			vals := make([]string, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if err := rows.Scan(ptrs...); err != nil {
				rows.Close()
				return "", fmt.Errorf("read %s: %w", q.label, err)
			}
			for _, v := range vals {
				fmt.Fprintf(h, "%d:%s,", len(v), v)
			}
			h.Write([]byte{'\n'})
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return "", fmt.Errorf("read %s: %w", q.label, err)
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
