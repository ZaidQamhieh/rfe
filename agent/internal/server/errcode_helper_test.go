package server

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
)

// errCode returns the "code" field of a JSON error body. It lives in an
// untagged file so that tests shared by every platform can use it.
func errCode(t *testing.T, rr *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct{ Code string }
	_ = json.Unmarshal(rr.Body.Bytes(), &body)
	return body.Code
}
