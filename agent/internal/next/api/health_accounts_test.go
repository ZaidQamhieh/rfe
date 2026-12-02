package api_test

import (
	"encoding/json"
	"net/http"
	"testing"
)

// The public health answer says whether an account option is on, so the sign-in screens can hide login and
// register (FR-13). Every caller gets it: it is the one fact an unpaired caller needs to choose a sign-in path.
func TestHealthReportsWhetherAnAccountOptionIsOn(t *testing.T) {
	for _, tc := range []struct {
		name string
		opt  rigOptions
		want bool
	}{
		{"on", rigOptions{}, true},
		{"off", rigOptions{accountsOff: true}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newRig(t, tc.opt)
			res := r.do("GET", "/health", "", nil)
			if res.Code != http.StatusOK {
				t.Fatalf("health = %d %s", res.Code, res.Body.String())
			}
			var body struct {
				Status     string `json:"status"`
				AccountsOn *bool  `json:"accountsOn"`
			}
			if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.AccountsOn == nil || *body.AccountsOn != tc.want {
				t.Fatalf("accountsOn = %v, want %v: %s", body.AccountsOn, tc.want, res.Body.String())
			}
		})
	}
}
