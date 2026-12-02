package localapi

import (
	"errors"
	"strings"
	"testing"
)

const (
	testSID      = "S-1-5-21-1111111111-2222222222-3333333333-1001"
	testOtherSID = "S-1-5-21-1111111111-2222222222-3333333333-1002"
)

// goodCaller is a medium-integrity, unrestricted caller of testSID.
func goodCaller() callerToken {
	return callerToken{UserSID: testSID, IntegrityRID: integrityMedium}
}

// TestAdmitCaller: only the server's own user at medium integrity or above, with a plain token, is admitted;
// every other caller and every missing value is refused for its own reason.
func TestAdmitCaller(t *testing.T) {
	high := goodCaller()
	high.IntegrityRID = 0x3000
	low := goodCaller()
	low.IntegrityRID = 0x1000
	unread := goodCaller()
	unread.IntegrityRID = 0
	app := goodCaller()
	app.AppContainer = true
	restricted := goodCaller()
	restricted.Restricted = true
	other := goodCaller()
	other.UserSID = testOtherSID
	noUser := goodCaller()
	noUser.UserSID = ""
	lowerCase := goodCaller()
	lowerCase.UserSID = strings.ToLower(testSID)

	cases := []struct {
		name   string
		tok    callerToken
		server string
		want   error
	}{
		{"medium integrity", goodCaller(), testSID, nil},
		{"high integrity (elevated, same user)", high, testSID, nil},
		{"low integrity", low, testSID, errCallerLowIntegrity},
		{"integrity level not read", unread, testSID, errCallerLowIntegrity},
		{"AppContainer", app, testSID, errCallerAppContainer},
		{"restricted token", restricted, testSID, errCallerRestricted},
		{"another user", other, testSID, errCallerOtherUser},
		{"SID text differing only in case", lowerCase, testSID, errCallerOtherUser},
		{"no caller SID", noUser, testSID, errCallerUnknown},
		{"no server SID", goodCaller(), "", errCallerUnknown},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := admitCaller(tc.tok, tc.server); !errors.Is(got, tc.want) {
				t.Fatalf("admitCaller = %v, want %v", got, tc.want)
			}
		})
	}
}

// TestPipeNameSeparatesUsersAndDataDirs: the name carries the user's SID and a digest of the folder; the same
// inputs give the same name, a different user or folder gives another, and folder case and slash style do not matter.
func TestPipeNameSeparatesUsersAndDataDirs(t *testing.T) {
	base := PipeName(testSID, `C:\Users\a\.rfe`)
	if !strings.HasPrefix(base, `\\.\pipe\rfe-local-`+testSID+"-") {
		t.Fatalf("name %q lacks the prefix and the user SID", base)
	}
	if again := PipeName(testSID, `C:\Users\a\.rfe`); again != base {
		t.Fatalf("same inputs gave %q and %q", base, again)
	}
	if got := PipeName(testSID, `c:/users/a/.rfe`); got != base {
		t.Fatalf("case and slash style changed the name: %q vs %q", got, base)
	}
	if got := PipeName(testSID, `C:\Users\b\.rfe`); got == base {
		t.Fatalf("two data directories share the pipe %q", base)
	}
	if got := PipeName(testOtherSID, `C:\Users\a\.rfe`); got == base {
		t.Fatalf("two users share the pipe %q", base)
	}
	if len(base) > 256 {
		t.Fatalf("name is %d characters, a pipe name holds 256", len(base))
	}
}

// TestPipeNameAndSDDLRefuseANonSID: text that is not a SID never reaches a pipe name or a security descriptor.
func TestPipeNameAndSDDLRefuseANonSID(t *testing.T) {
	for _, bad := range []string{"", "S-1-5", "S-1-5-x", "S-1-5-21-1)(A;;GA;;;WD", "S-1-5-21-1001 ", "WD", "s-1-5-21-1-2-3", "S-1-5-21-1-2-3\n"} {
		if got := PipeName(bad, `C:\d`); got != "" {
			t.Errorf("PipeName(%q) = %q, want empty", bad, got)
		}
		if got, err := pipeSDDL(bad); err == nil {
			t.Errorf("pipeSDDL(%q) = %q, want an error", bad, got)
		}
	}
}

// TestPipeSDDLNamesOnlyTheUser: the access list is protected, denies network logons first, and grants exactly one
// SID.
func TestPipeSDDLNamesOnlyTheUser(t *testing.T) {
	got, err := pipeSDDL(testSID)
	if err != nil {
		t.Fatal(err)
	}
	want := "D:P(D;;GA;;;NU)(A;;GRGW;;;" + testSID + ")"
	if got != want {
		t.Fatalf("pipeSDDL = %q, want %q", got, want)
	}
	if n := strings.Count(got, "(A;"); n != 1 {
		t.Fatalf("%d allow entries in %q, want 1", n, got)
	}
}
