package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"testing"
)

const (
	appA = "app_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	appB = "app_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
)

func TestAdminAppsPolicyIsStoredAndReachesTheLiveSettings(t *testing.T) {
	r := newAdminRig(t)
	if err := r.admin.SetAppsPolicy(true, []string{appA, appB}); err != nil {
		t.Fatal(err)
	}
	if changed, err := r.d.settings.Refresh(); err != nil || !changed {
		t.Fatalf("Refresh = %v, %v; want the daemon to adopt the change", changed, err)
	}
	if g := r.d.settings.Get(); !g.AppsRestricted || len(g.AllowedApps) != 2 {
		t.Errorf("live settings: %+v", g)
	}
	var out bytes.Buffer
	if err := r.admin.AppsPolicy(context.Background(), &out); err != nil {
		t.Fatal(err)
	}
	var p struct {
		Restricted bool     `json:"restricted"`
		Allowed    []string `json:"allowed"`
		Apps       []any    `json:"apps"`
	}
	if err := json.Unmarshal(out.Bytes(), &p); err != nil || !p.Restricted || len(p.Allowed) != 2 || p.Apps == nil {
		t.Errorf("apps-policy printed %s (%v)", out.String(), err)
	}
}

func TestAdminAppsPolicyRefusesABadIDAndChangesNothing(t *testing.T) {
	r := newAdminRig(t)
	before := r.d.settings.Get().AllowedApps
	err := r.admin.SetAppsPolicy(true, []string{appA, "../etc/passwd"})
	if !errors.Is(err, ErrBadArgument) {
		t.Fatalf("err = %v, want ErrBadArgument", err)
	}
	if changed, _ := r.d.settings.Refresh(); changed || len(r.d.settings.Get().AllowedApps) != len(before) {
		t.Error("a refused policy must not be stored")
	}
}
