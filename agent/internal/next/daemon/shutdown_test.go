package daemon

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// downloadSize is far more than the socket buffers and the HTTP/2 window hold, so a client that stops reading
// leaves the download in flight.
const downloadSize = 32 << 20

// logSink collects the daemon's log lines.
type logSink struct {
	mu    sync.Mutex
	lines []string
}

func (s *logSink) logf(format string, args ...any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lines = append(s.lines, fmt.Sprintf(format, args...))
}

func (s *logSink) text() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.lines, "\n")
}

// serveOnLoopback runs d.Serve on a free loopback port and returns the base URL and the result of Serve.
func serveOnLoopback(t *testing.T, d *Daemon) (string, <-chan error) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- d.Serve(ln) }()
	return "https://" + ln.Addr().String(), done
}

func TestShutdownCutsInFlightDownloadCleanlyAndItResumes(t *testing.T) {
	for _, proto := range []struct {
		name  string
		major int
	}{{"http1", 1}, {"http2", 2}} {
		t.Run(proto.name, func(t *testing.T) {
			t.Setenv(envSidecars, sidecarOffWords[0])
			root, logs := t.TempDir(), &logSink{}
			opts := Options{
				Addr: "127.0.0.1:0", Name: "test-agent", DataDir: t.TempDir(), Roots: []string{root}, RootsExplicit: true,
				Version: "test", TrashDir: filepath.Join(t.TempDir(), "trash"), Restarter: stubRestarter{}, Logf: logs.logf,
			}
			want := make([]byte, downloadSize)
			for i := range want {
				want[i] = byte(i % 251)
			}
			path := filepath.Join(root, "big.bin")
			if err := os.WriteFile(path, want, 0o600); err != nil {
				t.Fatal(err)
			}
			d, err := New(opts)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(d.Close)
			token := registerOwner(t, d)

			// download asks for the file from the offset on, over the wanted protocol.
			download := func(d *Daemon, base string, from int) *http.Response {
				c := pinnedClient(d.Fingerprint())
				c.Transport.(*http.Transport).ForceAttemptHTTP2 = proto.major == 2
				t.Cleanup(c.CloseIdleConnections)
				req, err := http.NewRequest(http.MethodGet, base+"/v1/content?path="+url.QueryEscape(path), nil)
				if err != nil {
					t.Fatal(err)
				}
				req.Header.Set("Authorization", "Bearer "+token)
				if from > 0 {
					req.Header.Set("Range", "bytes="+strconv.Itoa(from)+"-")
				}
				resp, err := c.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { resp.Body.Close() })
				if resp.ProtoMajor != proto.major {
					t.Fatalf("protocol = %s, want HTTP/%d", resp.Proto, proto.major)
				}
				return resp
			}

			base, done := serveOnLoopback(t, d)
			resp := download(d, base, 0)
			head := make([]byte, 64<<10)
			if _, err := io.ReadFull(resp.Body, head); err != nil {
				t.Fatalf("status %d: %v", resp.StatusCode, err)
			}

			ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
			defer cancel()
			began := time.Now()
			if err := d.Shutdown(ctx); err != nil {
				t.Fatalf("Shutdown with a download in flight: %v", err)
			}
			if took := time.Since(began); took > 5*time.Second {
				t.Fatalf("Shutdown took %s", took)
			}
			rest, err := io.ReadAll(resp.Body)
			if err == nil {
				t.Fatalf("the cut download looked complete after %d bytes", len(head)+len(rest))
			}
			got := append(head, rest...)
			if len(got) >= downloadSize {
				t.Fatalf("the download was not cut: %d bytes", len(got))
			}
			if err := <-done; err != nil {
				t.Fatalf("Serve: %v", err)
			}
			d.Close()
			if s := logs.text(); strings.Contains(s, "deadline exceeded") || strings.Contains(s, "database is closed") {
				t.Fatalf("error logged for an expected stop:\n%s", s)
			}

			// The restarted agent answers the rest of the file from where the client stopped.
			again, err := New(opts)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(again.Close)
			base, _ = serveOnLoopback(t, again)
			resp = download(again, base, len(got))
			if resp.StatusCode != http.StatusPartialContent {
				t.Fatalf("resume status = %d, want 206", resp.StatusCode)
			}
			tail, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(append(got, tail...), want) {
				t.Fatalf("resumed file differs: %d + %d bytes", len(got), len(tail))
			}
			ctx2, cancel2 := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel2()
			if err := again.Shutdown(ctx2); err != nil {
				t.Fatal(err)
			}
		})
	}
}

// A request that keeps running after its connection is ended is a real fault, not an interrupted transfer.
func TestShutdownReportsARequestThatDoesNotStop(t *testing.T) {
	d, _ := newTestDaemon(t)
	entered, release := make(chan struct{}), make(chan struct{})
	defer close(release)
	d.handler = http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		close(entered)
		<-release
	})
	base, _ := serveOnLoopback(t, d)
	c := pinnedClient(d.Fingerprint())
	go func() {
		if resp, err := c.Get(base); err == nil {
			resp.Body.Close()
		}
	}()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("the request did not arrive")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	result := make(chan error, 1)
	go func() { result <- d.Shutdown(ctx) }()
	select {
	case err := <-result:
		if err == nil {
			t.Fatal("Shutdown = nil with a request still running")
		}
	case <-time.After(20 * time.Second):
		t.Fatal("Shutdown did not return")
	}
}
