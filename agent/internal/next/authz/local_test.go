package authz

import (
	"errors"
	"testing"
)

// TestLocalOwnerIsSubjectToReadOnlyAndRootsButNotAJail: the local owner has every grant and no jail, yet global
// read-only mode still refuses its writes and the roots still bound its paths.
func TestLocalOwnerIsSubjectToReadOnlyAndRootsButNotAJail(t *testing.T) {
	p := NewLocalOwner("1000")
	if !p.LocalOwner || !p.Admin || p.JailRoot != "" || p.ReadOnly || p.DeviceID != "local:1000" {
		t.Fatalf("principal = %+v", p)
	}
	roots := []string{"/data/share"}
	in := Target{Paths: []string{"/data/share/a"}}
	out := Target{Paths: []string{"/etc/passwd"}}

	if d := Decide(p, ActionModify, in, Policy{Roots: roots}); !d.Allowed {
		t.Fatalf("write inside the roots refused: %v", d.Err)
	}
	if d := Decide(p, ActionModify, in, Policy{ReadOnly: true, Roots: roots}); d.Allowed || !errors.Is(d.Err, ErrReadOnly) {
		t.Fatalf("write under global read-only = %+v, want ErrReadOnly", d)
	}
	if d := Decide(p, ActionBrowse, out, Policy{Roots: roots}); d.Allowed || !errors.Is(d.Err, ErrForbidden) {
		t.Fatalf("path outside the roots = %+v, want ErrForbidden", d)
	}
	for _, a := range []Action{ActionAdmin, ActionSelfOrAdmin, ActionWakeOnLAN, ActionViewApps, ActionLaunchApps, ActionKillApps} {
		if d := Decide(p, a, Target{}, Policy{}); !d.Allowed {
			t.Errorf("%v refused to the local owner: %v", a, d.Err)
		}
	}
}
