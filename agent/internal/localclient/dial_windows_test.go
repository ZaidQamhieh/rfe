//go:build windows

package localclient

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"github.com/Microsoft/go-winio"

	"github.com/ZaidQamhieh/rfe/agent/internal/localapi"
)

// These tests need a Windows run (they cannot run on the Linux development machine); they are compile-checked
// there with GOOS=windows go vet.

// TestDialVerifiesOwnServer: a pipe served by this very process (so the same user) passes the SID check and carries
// a request.
func TestDialVerifiesOwnServer(t *testing.T) {
	dir := t.TempDir()
	name := localapi.OwnPipeName(dir)
	ln, err := winio.ListenPipe(name, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })}
	go srv.Serve(ln)
	defer srv.Close()

	c := New(dir)
	defer c.Close()
	if err := c.Do(context.Background(), http.MethodGet, "/v1/health", nil, nil); err != nil {
		t.Fatalf("Do over a pipe of the same user = %v", err)
	}
}

// TestDialNoPipe: with no server the failure is a gone pipe, not a refusal.
func TestDialNoPipe(t *testing.T) {
	_, err := dial(context.Background(), t.TempDir())
	if err == nil || errors.Is(err, ErrServerOtherUser) {
		t.Fatalf("dial without a server = %v, want a plain connect failure", err)
	}
}
