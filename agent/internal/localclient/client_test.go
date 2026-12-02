//go:build unix

package localclient

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
	"github.com/ZaidQamhieh/rfe/agent/internal/localapi"
)

// shortDir is a data directory with a path short enough for a socket (sun_path holds about 100 bytes).
func shortDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "rfe")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

// listen serves h on the data directory's local socket until the test ends.
func listen(t *testing.T, dir string, h http.Handler) *net.UnixListener {
	t.Helper()
	sock := localapi.SocketPath(dir)
	if err := os.MkdirAll(filepath.Dir(sock), 0o700); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: h, ReadHeaderTimeout: time.Second}
	go srv.Serve(ln)
	t.Cleanup(func() { srv.Close() })
	return ln.(*net.UnixListener)
}

// TestDoSendsJSONAndDecodesTheAnswer: the method, path and JSON body reach the handler, and the answer is decoded.
func TestDoSendsJSONAndDecodesTheAnswer(t *testing.T) {
	dir := shortDir(t)
	listen(t, dir, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in map[string]int
		_ = json.NewDecoder(r.Body).Decode(&in)
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"method": r.Method, "path": r.URL.RequestURI(), "ct": r.Header.Get("Content-Type"), "n": in["n"]})
	}))
	c := New(dir)
	defer c.Close()
	var out struct {
		Method, Path, CT string
		N                int
	}
	var raw map[string]any
	if err := c.Do(context.Background(), http.MethodPatch, "/v1/devices/a?x=1", map[string]int{"n": 7}, &raw); err != nil {
		t.Fatal(err)
	}
	out.Method, out.Path, out.CT, out.N = raw["method"].(string), raw["path"].(string), raw["ct"].(string), int(raw["n"].(float64))
	if out.Method != "PATCH" || out.Path != "/v1/devices/a?x=1" || out.CT != "application/json" || out.N != 7 {
		t.Fatalf("handler saw %+v", out)
	}
}

// TestDoReadsAnErrorBodyAsAPIError: a 4xx answer with the contract's body is an *APIError carrying code and message.
func TestDoReadsAnErrorBodyAsAPIError(t *testing.T) {
	dir := shortDir(t)
	listen(t, dir, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		io.WriteString(w, `{"code":"NOT_FOUND","message":"no such device"}`)
	}))
	c := New(dir)
	defer c.Close()
	err := c.Do(context.Background(), http.MethodGet, "/v1/devices", nil, nil)
	var ae *APIError
	if !errors.As(err, &ae) || ae.Status != 404 || ae.Code != "NOT_FOUND" || ae.Error() != "no such device" {
		t.Fatalf("err = %#v, want the 404 NOT_FOUND APIError", err)
	}
}

// TestDoAnswers204AndPlainStatusErrors: 204 is success with nothing to decode; an error without a JSON body keeps its status.
func TestDoAnswers204AndPlainStatusErrors(t *testing.T) {
	dir := shortDir(t)
	listen(t, dir, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		http.Error(w, "boom", http.StatusBadGateway)
	}))
	c := New(dir)
	defer c.Close()
	var sink map[string]any
	if err := c.Do(context.Background(), http.MethodDelete, "/x", nil, &sink); err != nil {
		t.Fatalf("204: %v", err)
	}
	err := c.Do(context.Background(), http.MethodGet, "/x", nil, nil)
	var ae *APIError
	if !errors.As(err, &ae) || ae.Status != 502 || !strings.Contains(ae.Error(), "502") {
		t.Fatalf("err = %v, want an APIError for 502", err)
	}
}

// TestNoSocketIsDownAndCreatesNothing: with no socket and no lock the daemon is down, and the call writes nothing.
func TestNoSocketIsDownAndCreatesNothing(t *testing.T) {
	dir := shortDir(t)
	c := New(dir)
	defer c.Close()
	if err := c.Do(context.Background(), http.MethodGet, "/v1/devices", nil, nil); !errors.Is(err, ErrDaemonDown) {
		t.Fatalf("err = %v, want ErrDaemonDown", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("the call created %v in the data directory", entries)
	}
	if err := New(filepath.Join(dir, "missing")).Do(context.Background(), http.MethodGet, "/v1/devices", nil, nil); !errors.Is(err, ErrDaemonDown) {
		t.Fatalf("missing data directory: err = %v, want ErrDaemonDown", err)
	}
}

// TestNoSocketWhileTheLockIsHeldIsBusy: the daemon holds the data directory lock before it binds the socket, so an
// absent socket under a held lock means "starting", not "down".
func TestNoSocketWhileTheLockIsHeldIsBusy(t *testing.T) {
	dir := shortDir(t)
	lock, err := datalock.TryAcquire(dir, datalock.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	c := New(dir)
	defer c.Close()
	if err := c.Do(context.Background(), http.MethodGet, "/v1/devices", nil, nil); !errors.Is(err, ErrDaemonBusy) {
		t.Fatalf("err = %v, want ErrDaemonBusy", err)
	}
}

// TestNoSocketWithAnUnreadableLockIsNeitherDownNorBusy: when the lock check itself fails the state of the agent is
// unknown, so the error is the check's own and claims neither "down" nor "busy".
func TestNoSocketWithAnUnreadableLockIsNeitherDownNorBusy(t *testing.T) {
	boom := errors.New("lock file unreadable")
	old := lockHeld
	lockHeld = func(string) (bool, error) { return false, boom }
	t.Cleanup(func() { lockHeld = old })
	c := New(shortDir(t))
	defer c.Close()
	err := c.Do(context.Background(), http.MethodGet, "/v1/devices", nil, nil)
	if !errors.Is(err, boom) || errors.Is(err, ErrDaemonDown) || errors.Is(err, ErrDaemonBusy) {
		t.Fatalf("err = %v, want the lock check's own error and neither ErrDaemonDown nor ErrDaemonBusy", err)
	}
}

// TestLeftoverSocketFileIsDown: a socket file nobody listens on refuses the connection and counts as down.
func TestLeftoverSocketFileIsDown(t *testing.T) {
	dir := shortDir(t)
	sock := localapi.SocketPath(dir)
	if err := os.MkdirAll(filepath.Dir(sock), 0o700); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	ln.(*net.UnixListener).SetUnlinkOnClose(false)
	ln.Close()
	c := New(dir)
	defer c.Close()
	if err := c.Do(context.Background(), http.MethodGet, "/v1/devices", nil, nil); !errors.Is(err, ErrDaemonDown) {
		t.Fatalf("err = %v, want ErrDaemonDown", err)
	}
}

// TestOversizedAnswerIsRefused: an answer longer than the cap is not read into memory.
func TestOversizedAnswerIsRefused(t *testing.T) {
	dir := shortDir(t)
	listen(t, dir, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `["`)
		chunk := strings.Repeat("a", 1<<20)
		for i := 0; i <= maxResponseBytes>>20; i++ {
			io.WriteString(w, chunk)
		}
		io.WriteString(w, `"]`)
	}))
	c := New(dir)
	defer c.Close()
	var out []string
	if err := c.Do(context.Background(), http.MethodGet, "/big", nil, &out); !errors.Is(err, ErrResponseTooLarge) {
		t.Fatalf("err = %v, want ErrResponseTooLarge", err)
	}
}

// TestSlowDaemonTimesOut: a daemon that never answers ends the call at the client's timeout, and the failure is
// neither "down" nor "busy".
func TestSlowDaemonTimesOut(t *testing.T) {
	dir := shortDir(t)
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	listen(t, dir, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	c := New(dir)
	defer c.Close()
	c.http.Timeout = 100 * time.Millisecond
	err := c.Do(context.Background(), http.MethodGet, "/slow", nil, nil)
	if err == nil || errors.Is(err, ErrDaemonDown) || errors.Is(err, ErrDaemonBusy) {
		t.Fatalf("err = %v, want a timeout", err)
	}
}
