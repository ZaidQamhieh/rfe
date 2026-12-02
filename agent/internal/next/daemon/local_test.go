//go:build unix

package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

// TestStartLocalServesTheSameHandlerAndCloseRemovesTheSocket: the daemon's local socket answers the HTTPS routes'
// handler: /v1/health shows local-api to the socket's peer, an admin route works without a token, and Close removes
// the socket before the data directory lock goes.
func TestStartLocalServesTheSameHandlerAndCloseRemovesTheSocket(t *testing.T) {
	dir, err := os.MkdirTemp("", "rfe")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	d, err := New(Options{Addr: "127.0.0.1:0", DataDir: dir, Logf: t.Logf})
	if err != nil {
		t.Fatal(err)
	}
	closed := false
	t.Cleanup(func() {
		if !closed {
			d.Close()
		}
	})
	ln, err := d.StartLocal()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(ln.Path(), "/local/api.sock") {
		t.Fatalf("socket path = %s", ln.Path())
	}
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", ln.Path())
		},
	}}
	resp, err := client.Get("http://agent/v1/health")
	if err != nil {
		t.Fatal(err)
	}
	var h struct {
		Version  string   `json:"version"`
		Features []string `json:"features"`
	}
	err = json.NewDecoder(resp.Body).Decode(&h)
	resp.Body.Close()
	if err != nil || resp.StatusCode != 200 || !slices.Contains(h.Features, "local-api") {
		t.Fatalf("health over the socket = %d %+v (%v)", resp.StatusCode, h, err)
	}
	resp, err = client.Get("http://agent/v1/apps/policy") // an admin route, no token
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("apps policy over the socket = %d, want 200", resp.StatusCode)
	}
	resp, err = client.Post("http://agent/v1/login", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 404 {
		t.Fatalf("login over the socket = %d, want 404 (not served there)", resp.StatusCode)
	}
	d.Close()
	closed = true
	if _, err := os.Lstat(ln.Path()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("socket still there after Close: %v", err)
	}
}

// TestCloseEndsLiveLocalConnections (F): a local connection still in the middle of a request when the daemon closes is
// ended by Close (after the shutdown grace), so no local handler can run on closed services.
func TestCloseEndsLiveLocalConnections(t *testing.T) {
	dir, err := os.MkdirTemp("", "rfe")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	d, err := New(Options{Addr: "127.0.0.1:0", DataDir: dir, Logf: t.Logf})
	if err != nil {
		t.Fatal(err)
	}
	closed := false
	t.Cleanup(func() {
		if !closed {
			d.Close()
		}
	})
	ln, err := d.StartLocal()
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.Dial("unix", ln.Path())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	// Half a request: the server is reading it, so Shutdown cannot treat the connection as idle.
	if _, err := conn.Write([]byte("GET /v1/health HTTP/1.1\r\nHost: agent\r\n")); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	done := make(chan struct{})
	go func() { d.Close(); close(done) }()
	select {
	case <-done:
		closed = true
	case <-time.After(10 * time.Second):
		t.Fatal("Close did not return")
	}
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := conn.Read(make([]byte, 1)); err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("the live local connection was left open after Close (read error: %v)", err)
	}
}
