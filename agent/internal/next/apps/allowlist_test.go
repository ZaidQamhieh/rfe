package apps

import (
	"context"
	"errors"
	"testing"
)

func allowOnly(ids ...string) func(*Config) {
	return func(c *Config) { c.Allowlist = func() (bool, []string) { return true, ids } }
}

func TestAllowlistHidesAppsThatAreNotAllowed(t *testing.T) {
	r := newRig(t, allowOnly(idLaunchable))
	cat, err := r.svc.List(context.Background(), device("d", true, true), anyPolicy)
	if err != nil {
		t.Fatal(err)
	}
	if len(cat.Apps) != 1 || cat.Apps[0].ID != idLaunchable {
		t.Fatalf("catalog = %+v, want only the allowed app", cat.Apps)
	}
}

func TestAllowlistRefusesLaunchOfAnAppThatIsNotAllowed(t *testing.T) {
	r := newRig(t, allowOnly(idListedOnly))
	err := r.svc.Launch(context.Background(), device("d", true, true), anyPolicy, idLaunchable)
	if !errors.Is(err, ErrAppNotAllowed) {
		t.Fatalf("err = %v, want APP_NOT_ALLOWED", err)
	}
	if len(r.launcher.got) != 0 {
		t.Fatal("the launcher ran for an app that is not allowed")
	}
}

func TestAllowlistAllowsLaunchOfAnAllowedApp(t *testing.T) {
	r := newRig(t, allowOnly(idLaunchable))
	if err := r.svc.Launch(context.Background(), device("d", true, true), anyPolicy, idLaunchable); err != nil {
		t.Fatal(err)
	}
}

func TestAllowlistRestrictedWithNoAppsAllowsNothing(t *testing.T) {
	r := newRig(t, allowOnly())
	cat, _ := r.svc.List(context.Background(), device("d", true, true), anyPolicy)
	if len(cat.Apps) != 0 {
		t.Fatalf("catalog = %+v, want empty", cat.Apps)
	}
	if err := r.svc.Launch(context.Background(), device("d", true, true), anyPolicy, idLaunchable); !errors.Is(err, ErrAppNotAllowed) {
		t.Fatalf("err = %v", err)
	}
}

func TestAllowlistNotRestrictedChangesNothing(t *testing.T) {
	r := newRig(t, func(c *Config) { c.Allowlist = func() (bool, []string) { return false, nil } })
	cat, _ := r.svc.List(context.Background(), device("d", true, true), anyPolicy)
	if len(cat.Apps) != 2 {
		t.Fatalf("catalog = %+v, want both apps", cat.Apps)
	}
}

func TestAllowlistIsReadLiveEachCall(t *testing.T) {
	restricted := false
	r := newRig(t, func(c *Config) { c.Allowlist = func() (bool, []string) { return restricted, nil } })
	if err := r.svc.Launch(context.Background(), device("d", true, true), anyPolicy, idLaunchable); err != nil {
		t.Fatal(err)
	}
	restricted = true
	r.clock.advance(61e9)
	if err := r.svc.Launch(context.Background(), device("d", true, true), anyPolicy, idLaunchable); !errors.Is(err, ErrAppNotAllowed) {
		t.Fatalf("err = %v, want refusal once restricted", err)
	}
}

func TestAllowlistRefusesKillAndKillAllAndIconOfAnAppThatIsNotAllowed(t *testing.T) {
	r := newRig(t, allowOnly(idListedOnly))
	p := device("d", true, true)
	if err := r.svc.Kill(context.Background(), p, anyPolicy, idLaunchable, "p0123456789abcdef", false); !errors.Is(err, ErrAppNotAllowed) {
		t.Fatalf("Kill err = %v", err)
	}
	if _, err := r.svc.KillAll(context.Background(), p, anyPolicy, idLaunchable, false); !errors.Is(err, ErrAppNotAllowed) {
		t.Fatalf("KillAll err = %v", err)
	}
	if _, err := r.svc.Icon(context.Background(), p, anyPolicy, idLaunchable); !errors.Is(err, ErrAppNotAllowed) {
		t.Fatalf("Icon err = %v", err)
	}
}

func TestAllowlistDoesNotLimitTheUnrestrictedContext(t *testing.T) {
	r := newRig(t, allowOnly())
	cat, _ := r.svc.List(WithUnrestricted(context.Background()), device("d", true, true), anyPolicy)
	if len(cat.Apps) != 2 {
		t.Fatalf("catalog = %+v, want every app", cat.Apps)
	}
}
