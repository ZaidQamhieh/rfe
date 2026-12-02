package store

import "fmt"

// AppendAudit stores one audit entry in a transaction, trims its class to the newest retain entries and returns
// the new id. An empty class counts as owner; an unknown class is an error. The database assigns the ID field.
func (s *DB) AppendAudit(e AuditEntry, retain int) (int64, error) {
	if e.Class == "" {
		e.Class = AuditClassOwner
	}
	switch e.Class {
	case AuditClassOwner, AuditClassDevice, AuditClassAnonymous:
	default:
		return 0, fmt.Errorf("audit entry: unknown class %q", e.Class)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`INSERT INTO audit_log (at,action,actor,target,detail,class) VALUES (?,?,?,?,?,?)`,
		e.At, e.Action, e.Actor, e.Target, e.Detail, e.Class)
	if err != nil {
		return 0, fmt.Errorf("insert audit entry: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return 0, err
	}
	if retain > 0 {
		// Delete this class's rows that are older than its newest retain rows.
		if _, err := tx.Exec(`DELETE FROM audit_log WHERE class = ? AND id <= (
			SELECT id FROM audit_log WHERE class = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`, e.Class, e.Class, retain); err != nil {
			return 0, fmt.Errorf("trim audit log: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	if fn := s.auditActionHook.Load(); fn != nil {
		(*fn)(e.Action)
	}
	return id, nil
}

// SetAuditActionHook sets fn to run after each stored audit entry, with that entry's action. fn must not block.
func (s *DB) SetAuditActionHook(fn func(action string)) { s.auditActionHook.Store(&fn) }

// ListAudit returns up to limit entries, newest first. A beforeID above zero limits them to smaller ids.
// A limit of 0 or less returns nothing.
func (s *DB) ListAudit(limit int, beforeID int64) ([]AuditEntry, error) {
	if limit <= 0 {
		return nil, nil
	}
	query := `SELECT id,at,action,actor,target,detail FROM audit_log `
	args := []any{}
	if beforeID > 0 {
		query += `WHERE id < ? `
		args = append(args, beforeID)
	}
	query += `ORDER BY id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []AuditEntry
	for rows.Next() {
		var a AuditEntry
		if err := rows.Scan(&a.ID, &a.At, &a.Action, &a.Actor, &a.Target, &a.Detail); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}
