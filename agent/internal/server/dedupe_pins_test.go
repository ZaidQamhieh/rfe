package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/ZaidQamhieh/rfe/agent/internal/fsops"
	"github.com/ZaidQamhieh/rfe/agent/internal/store"
)

// These tests pin the current status codes, error codes and message texts of the call sites that the
// read-only, JSON-body and limit-parsing helpers cover. They must pass unchanged before and after the refactor.

func assertAPIError(t *testing.T, rr *httptest.ResponseRecorder, wantStatus int, wantCode, wantMsg string) {
	t.Helper()
	if rr.Code != wantStatus {
		t.Fatalf("status = %d, want %d; body=%s", rr.Code, wantStatus, rr.Body.String())
	}
	var got apiError
	if err := json.Unmarshal(rr.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode error body %q: %v", rr.Body.String(), err)
	}
	if got.Code != wantCode || got.Message != wantMsg {
		t.Fatalf("error = {%q %q}, want {%q %q}", got.Code, got.Message, wantCode, wantMsg)
	}
}

func TestReadOnlyDenialSitesPinned(t *testing.T) {
	root := t.TempDir()
	roOps := fsops.New([]string{root}, true)
	roMsg := fsops.ErrReadOnly.Error()

	t.Run("requireWritable middleware", func(t *testing.T) {
		h := requireWritable(roOps)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
		}))
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, httptest.NewRequest(http.MethodPost, "/", nil))
		assertAPIError(t, rr, http.StatusForbidden, "READ_ONLY", roMsg)
	})

	t.Run("chmod handler", func(t *testing.T) {
		rr := httptest.NewRecorder()
		chmodHandler(roOps)(rr, httptest.NewRequest(http.MethodPost, "/v1/fs/chmod", strings.NewReader(`{"path":"/a","mode":"644"}`)))
		assertAPIError(t, rr, http.StatusForbidden, "READ_ONLY", roMsg)
	})

	t.Run("empty trash handler", func(t *testing.T) {
		rr := httptest.NewRecorder()
		emptyTrashHandler(roOps, t.TempDir())(rr, httptest.NewRequest(http.MethodDelete, "/v1/trash", nil))
		assertAPIError(t, rr, http.StatusForbidden, "READ_ONLY", roMsg)
	})

	t.Run("handleFsError exact sentinel", func(t *testing.T) {
		rr := httptest.NewRecorder()
		handleFsError(rr, fsops.ErrReadOnly)
		assertAPIError(t, rr, http.StatusForbidden, "READ_ONLY", roMsg)
	})

	t.Run("handleFsError keeps wrapped text", func(t *testing.T) {
		rr := httptest.NewRecorder()
		handleFsError(rr, fmt.Errorf("copy: %w", fsops.ErrReadOnly))
		assertAPIError(t, rr, http.StatusForbidden, "READ_ONLY", "copy: "+roMsg)
	})
}

func TestJSONBodySitesPinned(t *testing.T) {
	root := t.TempDir()
	ops := fsops.New([]string{root}, false)
	cfg := Config{TrashDir: t.TempDir()}
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			next.ServeHTTP(w, req.WithContext(withDevice(req.Context(), &store.Device{ViaLogin: true})))
		})
	})
	r.Use(deviceJailMiddleware(ops))
	r.Route("/v1", func(r chi.Router) {
		registerFsRoutes(r, cfg, ops, noIndex{})
	})
	oversize := `{"path":"` + strings.Repeat("a", maxJSONBody) + `"}`

	tests := []struct {
		name, method, path, body string
		wantStatus               int
		wantCode, wantMsg        string
	}{
		// Lenient sites: any decode error answers the site's own message.
		{"folder malformed", http.MethodPost, "/v1/fs/folder", `{not json`, 400, "BAD_REQUEST", "path required"},
		{"folder oversized", http.MethodPost, "/v1/fs/folder", oversize, 400, "BAD_REQUEST", "path required"},
		{"folder empty body", http.MethodPost, "/v1/fs/folder", ``, 400, "BAD_REQUEST", "path required"},
		{"file malformed", http.MethodPost, "/v1/fs/file", `{not json`, 400, "BAD_REQUEST", "path required"},
		{"rename missing dst", http.MethodPatch, "/v1/fs/rename", `{"src":"/a"}`, 400, "BAD_REQUEST", "src and dst required"},
		{"rename malformed", http.MethodPatch, "/v1/fs/rename", `{not json`, 400, "BAD_REQUEST", "src and dst required"},
		// decodeJSONBody sites: 400 invalid JSON body, 413 when over the cap, trailing data rejected.
		{"chmod malformed", http.MethodPost, "/v1/fs/chmod", `{not json`, 400, "BAD_REQUEST", "invalid JSON body"},
		{"chmod oversized", http.MethodPost, "/v1/fs/chmod", oversize, 413, "PAYLOAD_TOO_LARGE", "request body too large"},
		{"chmod trailing data", http.MethodPost, "/v1/fs/chmod", `{"path":"/a","mode":"644"} {}`, 400, "BAD_REQUEST", "unexpected trailing data"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			rr := httptest.NewRecorder()
			r.ServeHTTP(rr, httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body)))
			if rr.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d; body=%s", rr.Code, tc.wantStatus, rr.Body.String())
			}
			var got apiError
			if err := json.Unmarshal(rr.Body.Bytes(), &got); err != nil {
				t.Fatalf("decode error body: %v", err)
			}
			if got.Code != tc.wantCode || got.Message != tc.wantMsg {
				t.Fatalf("error = {%q %q}, want {%q %q}", got.Code, got.Message, tc.wantCode, tc.wantMsg)
			}
		})
	}
}

func TestListDirLimitPinned(t *testing.T) {
	// newFsFixture holds three entries: a.txt, b.txt and sub.
	tests := []struct {
		name, limit string
		want        int
	}{
		{"absent", "", 3},
		{"one", "1", 1},
		{"two", "2", 2},
		{"zero falls back to default", "0", 3},
		{"negative falls back to default", "-1", 3},
		{"not a number falls back to default", "abc", 3},
		{"out of int range falls back to default", "99999999999999999999", 3},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			ops, root := newFsFixture(t)
			target := "/v1/fs?path=" + root
			if tc.limit != "" {
				target += "&limit=" + tc.limit
			}
			rr := httptest.NewRecorder()
			listDirHandler(ops)(rr, httptest.NewRequest(http.MethodGet, target, nil))
			if rr.Code != http.StatusOK {
				t.Fatalf("status = %d: %s", rr.Code, rr.Body.String())
			}
			var listing fsops.Listing
			if err := json.Unmarshal(rr.Body.Bytes(), &listing); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if len(listing.Entries) != tc.want {
				t.Fatalf("entries = %d, want %d", len(listing.Entries), tc.want)
			}
		})
	}
}
