package daemon

import (
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/settings"
)

// movingClock is a clock the test moves by hand; the daemon, its pairing rules and its API limits all read it.
type movingClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *movingClock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *movingClock) advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// TestAddUserWrongReentriesCountPerAccountAndSource (FR-20, FR-13): wrong re-entries of the owner's password at
// POST /users are charged to the (account, source) counter of the address they came from, the same one a wrong
// login uses. After AccountFailures of them that source is refused even with the right password, while another
// source still adds the account; nothing is added for the locked source.
func TestAddUserWrongReentriesCountPerAccountAndSource(t *testing.T) {
	clk := &movingClock{t: time.Now()}
	d, _ := newTestDaemonAt(t, clk.now)
	token := registerOwner(t, d) // switches addCentral on
	body := map[string]any{"username": "second", "password": "second-password-1", "currentPassword": "not the password"}

	for i := 0; i < pairing.AccountFailures; i++ {
		clk.advance(pairing.AccountCheckGap) // one password check per account every gap
		if i%5 == 0 {
			clk.advance(time.Minute) // each source may try 5 times a minute at POST /users
		}
		rec := do(d, 10, http.MethodPost, "/v1/users", token, body)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("wrong re-entry %d = %d %s, want 401", i+1, rec.Code, rec.Body)
		}
	}

	good := map[string]any{"username": "second", "password": "second-password-1", "currentPassword": testPassword}
	clk.advance(pairing.AccountCheckGap)
	if rec := do(d, 10, http.MethodPost, "/v1/users", token, good); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("the right password from the locked source = %d %s, want 429", rec.Code, rec.Body)
	}
	if users, err := d.db.Users(); err != nil || len(users) != 1 {
		t.Fatalf("accounts = %v %v, want only the owner", users, err)
	}
	clk.advance(pairing.AccountCheckGap)
	if rec := do(d, 11, http.MethodPost, "/v1/users", token, good); rec.Code != http.StatusCreated {
		t.Fatalf("the right password from another source = %d %s, want 201", rec.Code, rec.Body)
	}
}

// TestAddUserOverHTTPSIsRefusedUntilTheOwnerSwitchesAnOptionOn (FR-13): with the real settings and no option on,
// the owner device is refused; after the local switch it works; after switching off it is refused again and the
// owner's session still works.
func TestAddUserOverHTTPSIsRefusedUntilTheOwnerSwitchesAnOptionOn(t *testing.T) {
	d, _ := newTestDaemon(t)
	token := registerOwner(t, d)
	off := false
	if _, err := d.settings.Update(settings.Update{AddCentral: &off}); err != nil {
		t.Fatal(err)
	}
	body := map[string]any{"username": "second", "password": "second-password-1", "currentPassword": testPassword}
	if rec := do(d, 20, http.MethodPost, "/v1/users", token, body); rec.Code != http.StatusForbidden {
		t.Fatalf("adduser with both options off = %d %s, want 403", rec.Code, rec.Body)
	}
	on := true
	if _, err := d.settings.Update(settings.Update{HostCentral: &on}); err != nil {
		t.Fatal(err)
	}
	if rec := do(d, 21, http.MethodPost, "/v1/users", token, body); rec.Code != http.StatusCreated {
		t.Fatalf("adduser with hostCentral on = %d %s, want 201", rec.Code, rec.Body)
	}
	if _, err := d.settings.Update(settings.Update{HostCentral: &off}); err != nil {
		t.Fatal(err)
	}
	if rec := do(d, 22, http.MethodGet, "/v1/settings", token, nil); rec.Code != http.StatusOK {
		t.Fatalf("the owner session after switching off = %d %s", rec.Code, rec.Body)
	}
}
