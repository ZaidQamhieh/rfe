package localclient

import (
	"errors"
	"strings"
	"testing"
)

const (
	sidMe    = "S-1-5-21-1-2-3-1001"
	sidOther = "S-1-5-21-1-2-3-1002"
)

// TestCheckServerSID: only the same SID passes; another user, or any missing value, is refused.
func TestCheckServerSID(t *testing.T) {
	cases := []struct {
		name        string
		server, own string
		refused     bool
	}{
		{"same user", sidMe, sidMe, false},
		{"other user", sidOther, sidMe, true},
		{"server unreadable", "", sidMe, true},
		{"own unreadable", sidMe, "", true},
		{"both unreadable", "", "", true},
		{"prefix of the own SID", "S-1-5-21-1-2-3-100", sidMe, true},
		{"different case", strings.ToLower(sidMe), sidMe, true},
	}
	for _, c := range cases {
		err := checkServerSID(c.server, c.own)
		if c.refused != (err != nil) {
			t.Errorf("%s: checkServerSID(%q, %q) = %v, refused want %v", c.name, c.server, c.own, err, c.refused)
		}
		if c.refused && !errors.Is(err, ErrServerOtherUser) {
			t.Errorf("%s: error %v is not ErrServerOtherUser", c.name, err)
		}
	}
}

// TestServerRefusalWording: the refusal says nothing was sent, in plain words.
func TestServerRefusalWording(t *testing.T) {
	msg := ErrServerOtherUser.Error()
	for _, want := range []string{"different user", "nothing was sent"} {
		if !strings.Contains(msg, want) {
			t.Errorf("%q does not contain %q", msg, want)
		}
	}
}
