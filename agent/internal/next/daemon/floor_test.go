//go:build unix

package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/minclient"
)

// floorDaemon starts a daemon on dir and returns a client for its local socket.
func floorDaemon(t *testing.T, dir string) *http.Client {
	t.Helper()
	d, err := New(Options{Addr: "127.0.0.1:0", DataDir: dir, Logf: t.Logf})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	ln, err := d.StartLocal()
	if err != nil {
		t.Fatal(err)
	}
	return &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", ln.Path())
		},
	}}
}

// floorOf asks /v1/health through c, sending the extra header, query and body a hostile peer might use, and
// returns the minimum client apiVersion the daemon reports.
func floorOf(t *testing.T, c *http.Client, attack bool) int {
	t.Helper()
	url, body := "http://agent/v1/health", ""
	if attack {
		url += "?minClientApiVersion=99&min_client=99"
		body = `{"minClientApiVersion":99}`
	}
	req, err := http.NewRequest(http.MethodGet, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if attack {
		req.Header.Set("X-RFE-Min-Client-Api", "99")
		req.Header.Set("X-RFE-Client-Api", "99")
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var h struct {
		Min *int `json:"minClientApiVersion"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&h); err != nil || resp.StatusCode != 200 || h.Min == nil {
		t.Fatalf("health = %d, floor %v, err %v", resp.StatusCode, h.Min, err)
	}
	return *h.Min
}

func newFloorDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "rfe")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

// FR-12: with no raised floor /health reports the compiled-in one; a persisted floor is reported; a header, query or
// body carrying a floor changes nothing; a floor raised on disk while the daemon runs shows at once and an older file
// put back afterwards does not lower it.
func TestHealthReportsTheMinimumClientFloor(t *testing.T) {
	dir := newFloorDir(t)
	c := floorDaemon(t, dir)
	if got := floorOf(t, c, false); got != minclient.Compiled {
		t.Fatalf("fresh floor = %d, want %d", got, minclient.Compiled)
	}
	if got := floorOf(t, c, true); got != minclient.Compiled {
		t.Fatalf("a request carrying a floor moved it to %d", got)
	}
	if _, err := minclient.Raise(dir, 8); err != nil {
		t.Fatal(err)
	}
	if got := floorOf(t, c, false); got != 8 {
		t.Fatalf("floor after a raise on disk = %d, want 8", got)
	}
	if err := os.WriteFile(filepath.Join(dir, minclient.File), []byte(`{"minClientApiVersion":2}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := floorOf(t, c, true); got != 8 {
		t.Fatalf("floor after an older file replaced it = %d, want 8", got)
	}
}

func TestHealthFloorStartsFromThePersistedFile(t *testing.T) {
	dir := newFloorDir(t)
	if _, err := minclient.Raise(dir, 5); err != nil {
		t.Fatal(err)
	}
	if got := floorOf(t, floorDaemon(t, dir), false); got != 5 {
		t.Fatalf("floor = %d, want the persisted 5", got)
	}
}

// A damaged floor file stops the daemon instead of letting it fall back to a lower floor.
func TestDaemonRefusesToStartWithADamagedFloorFile(t *testing.T) {
	dir := newFloorDir(t)
	if err := os.WriteFile(filepath.Join(dir, minclient.File), []byte("nope"), 0o600); err != nil {
		t.Fatal(err)
	}
	d, err := New(Options{Addr: "127.0.0.1:0", DataDir: dir, Logf: t.Logf})
	if err == nil {
		d.Close()
	}
	if !errors.Is(err, minclient.ErrCorrupt) {
		t.Fatalf("New error = %v, want minclient.ErrCorrupt", err)
	}
}
