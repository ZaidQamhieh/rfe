package settings

import (
	"reflect"
	"testing"
)

// A new database starts with the allowlist on and nothing allowed.
func TestAppAllowlistStartsOnForANewDatabase(t *testing.T) {
	db, _ := openDB(t)
	s := mustOpen(t, db, Options{HomeDir: t.TempDir()})
	if g := s.Get(); !g.AppsRestricted || len(g.AllowedApps) != 0 {
		t.Fatalf("defaults = %+v", g)
	}
}

// A database that already had settings (an upgrade) keeps its phones working:
// no row is added and the allowlist stays off.
func TestAppAllowlistStaysOffForAnExistingDatabase(t *testing.T) {
	db, _ := openDB(t)
	if err := db.SeedSettings(map[string]string{KeyRoots: t.TempDir()}); err != nil {
		t.Fatal(err)
	}
	s := mustOpen(t, db, Options{HomeDir: t.TempDir()})
	if g := s.Get(); g.AppsRestricted {
		t.Fatalf("an upgrade turned the allowlist on: %+v", g)
	}
	if rows, _ := db.Settings(); rows[KeyAppsRestricted] != "" {
		t.Fatalf("an upgrade wrote %q", rows[KeyAppsRestricted])
	}
}

func TestAppAllowlistIsStoredCleanedAndSurvivesReopen(t *testing.T) {
	db, _ := openDB(t)
	opts := Options{HomeDir: t.TempDir()}
	s := mustOpen(t, db, opts)
	got, err := s.Update(Update{AppsRestricted: ptr(true), AllowedApps: ptr([]string{" b ", "a", "b", ""})})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"a", "b"}
	if !got.AppsRestricted || !reflect.DeepEqual(got.AllowedApps, want) {
		t.Fatalf("got %+v", got)
	}
	again := mustOpen(t, db, opts).Get()
	if !again.AppsRestricted || !reflect.DeepEqual(again.AllowedApps, want) {
		t.Fatalf("after reopen %+v", again)
	}
}

func TestSameAppAllowlistWritesNothing(t *testing.T) {
	db, _ := openDB(t)
	spy := &spyStore{DB: db}
	s := mustOpen(t, spy, Options{HomeDir: t.TempDir()})
	s.Update(Update{AllowedApps: ptr([]string{"a"})})
	n := spy.writes
	s.Update(Update{AllowedApps: ptr([]string{"a"})})
	if spy.writes != n {
		t.Fatal("an unchanged allowlist was written again")
	}
}
