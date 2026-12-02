package settings

import "testing"

func TestRefreshAdoptsChangesWrittenByAnotherService(t *testing.T) {
	db, _ := openDB(t)
	live := mustOpen(t, db, Options{HomeDir: t.TempDir()})
	other := mustOpen(t, db, Options{HomeDir: t.TempDir()})
	if _, err := other.Update(Update{AppsRestricted: ptr(true), AllowedApps: ptr([]string{"app_a"})}); err != nil {
		t.Fatal(err)
	}
	var seen int
	live.Subscribe(func(Change) { seen++ })
	changed, err := live.Refresh()
	if err != nil || !changed {
		t.Fatalf("Refresh = %v, %v; want a change", changed, err)
	}
	if g := live.Get(); !g.AppsRestricted || len(g.AllowedApps) != 1 || g.AllowedApps[0] != "app_a" {
		t.Errorf("after refresh: %+v", g)
	}
	if seen != 1 {
		t.Errorf("subscribers told %d times, want 1", seen)
	}
	if changed, err := live.Refresh(); err != nil || changed {
		t.Errorf("second Refresh = %v, %v; want no change", changed, err)
	}
}
