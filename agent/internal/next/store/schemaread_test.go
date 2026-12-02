package store

import (
	"path/filepath"
	"testing"
)

func TestReadSchemaStateFreshDatabase(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(filepath.Join(dir, DBFile))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.PrepareForCopy(); err != nil {
		t.Fatal(err)
	}
	db.Close()
	uv, minc, err := ReadSchemaState(dir)
	if err != nil || uv != SchemaVersion || minc != SchemaVersion {
		t.Fatalf("ReadSchemaState = (%d, %d, %v), want (%d, %d, nil)", uv, minc, err, SchemaVersion, SchemaVersion)
	}
}

func TestReadSchemaStateMissingDatabase(t *testing.T) {
	if _, _, err := ReadSchemaState(t.TempDir()); err == nil {
		t.Fatal("a missing database must be an error")
	}
}

func TestReadSchemaStateHonoursMinCompatible(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(filepath.Join(dir, DBFile))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec("INSERT INTO meta(key, value) VALUES('min_compatible', '1')"); err != nil {
		t.Fatal(err)
	}
	if err := db.PrepareForCopy(); err != nil {
		t.Fatal(err)
	}
	db.Close()
	if _, minc, err := ReadSchemaState(dir); err != nil || minc != 1 {
		t.Fatalf("min_compatible = (%d, %v), want 1", minc, err)
	}
}
