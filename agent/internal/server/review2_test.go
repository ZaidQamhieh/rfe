package server

import (
	"context"
	"errors"
	"github.com/ZaidQamhieh/rfe/agent/internal/fsops"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func shareGet(h http.HandlerFunc, method, tok string, hdr map[string]string) *httptest.ResponseRecorder {
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(method, "/v1/share/"+tok, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	req = withURLParam(req, map[string]string{"token": tok})
	h(rr, req)
	return rr
}

// A HEAD probe is refused without spending the link.
func TestServeShare_HeadDoesNotSpendLink(t *testing.T) {
	ops, root := newFsFixture(t)
	db, _ := newTestDeps(t)
	h := serveShareHandler(db, ops, nil)
	if err := db.CreateShareToken(hashShareToken("t-head"), filepath.Join(root, "a.txt"), "", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if rr := shareGet(h, http.MethodHead, "t-head", nil); rr.Code != http.StatusMethodNotAllowed {
		t.Fatalf("HEAD = %d, want 405", rr.Code)
	}
	if rr := shareGet(h, http.MethodGet, "t-head", nil); rr.Code != http.StatusOK || rr.Body.String() != "hello" {
		t.Fatalf("GET after HEAD = %d %q, want 200 hello", rr.Code, rr.Body.String())
	}
}

// Conditional headers do not turn the one use into a 304.
func TestServeShare_ConditionalGetServesFullBody(t *testing.T) {
	for name, hdr := range map[string]map[string]string{
		"modified":   {"If-Modified-Since": time.Now().Add(time.Hour).UTC().Format(http.TimeFormat)},
		"none-match": {"If-None-Match": "*"},
	} {
		t.Run(name, func(t *testing.T) {
			ops, root := newFsFixture(t)
			db, _ := newTestDeps(t)
			h := serveShareHandler(db, ops, nil)
			if err := db.CreateShareToken(hashShareToken("t-"+name), filepath.Join(root, "a.txt"), "", time.Now().Add(time.Hour)); err != nil {
				t.Fatal(err)
			}
			rr := shareGet(h, http.MethodGet, "t-"+name, hdr)
			if rr.Code != http.StatusOK || rr.Body.String() != "hello" {
				t.Fatalf("= %d %q, want 200 hello", rr.Code, rr.Body.String())
			}
		})
	}
}

// A refusal after the checks (file gone) does not burn the link.
func TestServeShare_MissingFileDoesNotSpendLink(t *testing.T) {
	ops, root := newFsFixture(t)
	db, _ := newTestDeps(t)
	h := serveShareHandler(db, ops, nil)
	if err := db.CreateShareToken(hashShareToken("t-gone"), filepath.Join(root, "nope.txt"), "", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if rr := shareGet(h, http.MethodGet, "t-gone", nil); rr.Code != http.StatusNotFound {
		t.Fatalf("= %d, want 404", rr.Code)
	}
	toks, err := db.ListShareTokens("")
	if err != nil || len(toks) != 1 {
		t.Fatalf("token after refusal: %v (err %v), want it still present", toks, err)
	}
}

// Ranged fetches are served as 206 slices; the link is spent once the slices cover the file, not by a probe.
func TestServeShare_RangedReadsSpendLinkOnceFileCovered(t *testing.T) {
	ops, root := newFsFixture(t)
	db, _ := newTestDeps(t)
	h := serveShareHandler(db, ops, nil)
	if err := db.CreateShareToken(hashShareToken("t-rng"), filepath.Join(root, "a.txt"), "", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	// a.txt is "hello" (5 bytes).
	for _, s := range []struct{ rng, want string }{{"bytes=0-0", "h"}, {"bytes=1-3", "ell"}} {
		if rr := shareGet(h, http.MethodGet, "t-rng", map[string]string{"Range": s.rng}); rr.Code != http.StatusPartialContent || rr.Body.String() != s.want {
			t.Fatalf("%s = %d %q, want 206 %q", s.rng, rr.Code, rr.Body.String(), s.want)
		}
	}
	if rr := shareGet(h, http.MethodGet, "t-rng", map[string]string{"Range": "bytes=4-4"}); rr.Code != http.StatusPartialContent || rr.Body.String() != "o" {
		t.Fatalf("last slice = %d %q, want 206 o", rr.Code, rr.Body.String())
	}
	if rr := shareGet(h, http.MethodGet, "t-rng", nil); rr.Code != http.StatusNotFound {
		t.Fatalf("after the file was read in slices = %d, want 404 (spent)", rr.Code)
	}
}

func TestWriteHLSSegErr(t *testing.T) {
	for _, c := range []struct {
		err  error
		code int
	}{
		{fsops.ErrForbidden, http.StatusForbidden},
		{fsops.ErrReadOnly, http.StatusForbidden},
		{os.ErrNotExist, http.StatusNotFound},
		{errors.New("ffmpeg exited"), http.StatusBadGateway},
	} {
		rr := httptest.NewRecorder()
		writeHLSSegErr(rr, c.err)
		if rr.Code != c.code {
			t.Errorf("%v = %d %s, want %d", c.err, rr.Code, rr.Body.String(), c.code)
		}
	}
	rr := httptest.NewRecorder()
	writeHLSSegErr(rr, context.Canceled)
	if rr.Body.Len() != 0 {
		t.Errorf("cancelled request wrote %q, want nothing", rr.Body.String())
	}
}

func TestOpenTransferHandler_MalformedSHA256Is400(t *testing.T) {
	tm, ops := newTestTransferManager(t)
	for _, bad := range []string{"deadbeef", "sha256:" + strings.Repeat("0", 57), strings.Repeat("z", 64), strings.Repeat("0", 65)} {
		body := `{"path":"file.bin","size":1,"sha256":"` + bad + `","chunkSize":1024}`
		rr := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/v1/transfers", strings.NewReader(body))
		openTransferHandler(tm, ops)(rr, req)
		if rr.Code != http.StatusBadRequest || !strings.Contains(rr.Body.String(), "64 hex") {
			t.Fatalf("sha256 %q = %d %s, want 400 naming 64 hex", bad, rr.Code, rr.Body.String())
		}
	}
}

type errReader struct{ err error }

func (e errReader) Read([]byte) (int, error) { return 0, e.err }

type timeoutErr struct{}

func (timeoutErr) Error() string   { return "i/o timeout" }
func (timeoutErr) Timeout() bool   { return true }
func (timeoutErr) Temporary() bool { return true }

func chunkPutWithBodyError(t *testing.T, bodyErr error) *httptest.ResponseRecorder {
	t.Helper()
	tm, _ := newTestTransferManager(t)
	content := make([]byte, 16)
	id := "chunk-body-err"
	if _, err := tm.OpenSession(id, filepath.Join(t.TempDir(), "o.bin"), int64(len(content)), 16, sha256hex(content), false, ""); err != nil {
		t.Fatal(err)
	}
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPut, "/v1/transfers/"+id+"/chunks/0", errReader{bodyErr})
	req.Header.Set("X-Chunk-Sha256", sha256hex(content))
	req = asAdmin(withURLParam(req, map[string]string{"id": id, "n": "0"}))
	uploadChunkHandler(tm)(rr, req)
	return rr
}

func TestUploadChunkHandler_BodyReadErrors(t *testing.T) {
	if rr := chunkPutWithBodyError(t, errors.New("connection reset")); rr.Code != http.StatusBadRequest {
		t.Fatalf("read error = %d %s, want 400", rr.Code, rr.Body.String())
	}
	if rr := chunkPutWithBodyError(t, timeoutErr{}); rr.Code != http.StatusInternalServerError {
		t.Fatalf("timeout = %d %s, want 500 (retryable)", rr.Code, rr.Body.String())
	}
}
