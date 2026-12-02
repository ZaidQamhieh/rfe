package api_test

import (
	"os"
	"strings"
	"testing"
)

// C4 (protocol/compat.md): INVALID_NONCE is in the error enum, and the share routes' parameter names are the ones
// the spec documents: GET /share/{token} takes the raw token, DELETE takes the token's hash in the same segment.
// Both files are read so that a rename on either side fails here.
func TestC4ContractNamesMatchTheCode(t *testing.T) {
	spec := readFileOrFail(t, "../../../../protocol/openapi.yaml")
	routes := readFileOrFail(t, "routes.go")

	if !strings.Contains(spec, "- INVALID_NONCE\n") {
		t.Fatal("INVALID_NONCE is not in the openapi error code enum")
	}
	if !strings.Contains(spec, "The agent's router names it {tokenHash} for DELETE") {
		t.Fatal("openapi does not say the DELETE share segment is named {tokenHash} by the router")
	}
	for _, route := range []string{`{get, "/share/{token}"`, `{del, "/share/{tokenHash}"`} {
		if !strings.Contains(routes, route) {
			t.Fatalf("routes.go no longer has %s, which the spec documents", route)
		}
	}
}

func readFileOrFail(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}
