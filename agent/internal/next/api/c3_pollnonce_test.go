package api_test

import (
	"net/http"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
)

// C3 (protocol/compat.md): the pair-poll nonce is sent in X-RFE-Pair-Nonce, and the older nonce query parameter
// is still read when the header is absent. Either form must prove the phone that asked; the header wins when both
// are sent.
func TestPairPollNonceHeaderAndQueryProveTheAsker(t *testing.T) {
	for _, tc := range []struct {
		name   string
		header string
		query  string
		want   bool // true: the owner's answer (the pair response) is returned
	}{
		{"header only", clientNonce, "", true},
		{"query only, an older client", "", clientNonce, true},
		{"header wins over a wrong query", clientNonce, "wrong", true},
		{"a wrong header is refused even with a right query", "wrong", clientNonce, false},
		{"no nonce is refused", "", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newRig(t, rigOptions{})
			r.registerAdmin(newPhone("admin-1", 1))
			p := newPhone("phone-1", 2)
			nonce, sig := r.proof(p)
			var created struct {
				RequestID string `json:"requestId"`
			}
			r.do("POST", "/pairing/generate", "", nil, asLocal(localUser))
			r.do("POST", "/pair/request", "", map[string]any{
				"deviceLabel": "tablet", "deviceId": p.id, "devicePublicKey": p.pub, "nonce": nonce, "signature": sig,
				"clientNonceCommit": commitOf(t, clientNonce),
			}).json(t, &created)
			r.do("POST", "/pair/request/"+created.RequestID+"/reveal", "", map[string]any{"clientNonce": clientNonce})
			if res := r.do("POST", "/pair/requests/"+created.RequestID+"/approve", "", nil, asLocal(localUser)); res.Code != http.StatusNoContent {
				t.Fatalf("approve = %d %s", res.Code, res.Body.String())
			}
			path := "/pair/request/" + created.RequestID
			if tc.query != "" {
				path += "?nonce=" + tc.query
			}
			var opts []opt
			if tc.header != "" {
				opts = append(opts, withHeader(pairing.PollNonceHeader, tc.header))
			}
			res := r.do("GET", path, "", nil, opts...)
			var poll api.PollResponse
			res.json(t, &poll)
			got := poll.PairResponse != nil
			if got != tc.want {
				t.Fatalf("poll returned pair response = %v, want %v: %s", got, tc.want, res.Body.String())
			}
		})
	}
}
