//go:build unix

package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// C1 over the real local socket (protocol/compat.md): a missing path in a delete batch is a failed item with its own
// code, and the other paths in the same batch still run. The socket takes no token: this is the owner's path, not a
// TCP caller's.
func TestSocketScenarioDeleteMissingPathIsAFailedItem(t *testing.T) {
	dir := t.TempDir()
	d, err := New(Options{Addr: "127.0.0.1:0", DataDir: filepath.Join(dir, "data"), Roots: []string{dir}, RootsExplicit: true, Logf: t.Logf})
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
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", ln.Path())
		},
	}}

	present := filepath.Join(dir, "present.txt")
	if err := os.WriteFile(present, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	missing := filepath.Join(dir, "missing.txt")
	body, _ := json.Marshal(map[string]any{"paths": []string{missing, present}})
	req, _ := http.NewRequest(http.MethodDelete, "http://agent/v1/fs?permanent=true", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var reply struct {
		Results []struct {
			Path  string `json:"path"`
			OK    bool   `json:"ok"`
			Error *struct {
				Code string `json:"code"`
			} `json:"error"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&reply); err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("delete over the socket = %d (%v)", resp.StatusCode, err)
	}
	if len(reply.Results) != 2 {
		t.Fatalf("results = %+v, want two items", reply.Results)
	}
	if got := reply.Results[0]; got.OK || got.Error == nil || got.Error.Code != "PATH_NOT_FOUND" {
		t.Fatalf("missing path item = %+v, want ok=false code=PATH_NOT_FOUND", got)
	}
	if got := reply.Results[1]; !got.OK {
		t.Fatalf("present path item = %+v, want ok=true; the rest of the batch must still run", got)
	}
	if _, err := os.Stat(present); !os.IsNotExist(err) {
		t.Fatalf("present file still exists (err=%v): the batch's second item did not run", err)
	}
}
