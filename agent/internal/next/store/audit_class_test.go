package store

import "testing"

func auditCounts(t *testing.T, db *DB) map[string]int {
	t.Helper()
	rows, err := db.ListAudit(1000, 0)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]int{}
	for _, r := range rows {
		out[r.Action]++
	}
	return out
}

// TestAppendAuditTrimsEachClassOnItsOwn (FR-20): a class over its retain loses only its own oldest rows.
func TestAppendAuditTrimsEachClassOnItsOwn(t *testing.T) {
	db, _ := openTemp(t)
	const retain = 3
	add := func(class, action string, at int64) {
		t.Helper()
		if _, err := db.AppendAudit(AuditEntry{At: at, Action: action, Class: class}, retain); err != nil {
			t.Fatal(err)
		}
	}
	add("", "owner_default", 1) // an empty class is owner
	add(AuditClassOwner, "owner_row", 2)
	add(AuditClassDevice, "device_row", 3)
	for i := 0; i < 50; i++ {
		add(AuditClassAnonymous, "anon_row", int64(10+i))
	}
	got := auditCounts(t, db)
	if got["owner_default"] != 1 || got["owner_row"] != 1 || got["device_row"] != 1 || got["anon_row"] != retain {
		t.Fatalf("after an anonymous flood: %v, want the owner and device rows intact and %d anonymous", got, retain)
	}
	for i := 0; i < 10; i++ {
		add(AuditClassDevice, "device_row", int64(100+i))
	}
	got = auditCounts(t, db)
	if got["device_row"] != retain || got["owner_row"] != 1 || got["anon_row"] != retain {
		t.Fatalf("after a device flood: %v", got)
	}
}

func TestAppendAuditRejectsAnUnknownClass(t *testing.T) {
	db, _ := openTemp(t)
	if _, err := db.AppendAudit(AuditEntry{At: 1, Action: "pair", Class: "visitor"}, 5); err == nil {
		t.Fatal("an unknown class was stored")
	}
	if rows, _ := db.ListAudit(10, 0); len(rows) != 0 {
		t.Fatalf("a rejected entry left %d rows", len(rows))
	}
}
