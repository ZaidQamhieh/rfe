//go:build unix

package localapi

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
)

// newDir makes a short data directory (a Unix socket path is limited to about 100 bytes) holding its lock.
func newDir(t *testing.T) (string, *datalock.Lock) {
	t.Helper()
	dir, err := os.MkdirTemp("", "rfe")
	if err != nil {
		t.Fatal(err)
	}
	if dir, err = filepath.EvalSymlinks(dir); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	lock, err := datalock.Acquire(dir, datalock.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { lock.Close() })
	return dir, lock
}

func mustListen(t *testing.T, cfg Config) *Listener {
	t.Helper()
	l, err := Listen(cfg)
	if err != nil {
		t.Fatalf("Listen: %v", err)
	}
	t.Cleanup(func() { l.Close() })
	return l
}

// TestSocketAndFolderModes: the socket is 0600 and its folder 0700, at the path derived from the data directory.
func TestSocketAndFolderModes(t *testing.T) {
	dir, lock := newDir(t)
	l := mustListen(t, Config{DataDir: dir, Lock: lock})
	if l.Path() != SocketPath(dir) {
		t.Fatalf("path = %s, want %s", l.Path(), SocketPath(dir))
	}
	st, err := os.Lstat(l.Path())
	if err != nil || st.Mode().Type() != os.ModeSocket || st.Mode().Perm() != 0o600 {
		t.Fatalf("socket = %v, %v; want a 0600 socket", st, err)
	}
	if st, err := os.Lstat(filepath.Dir(l.Path())); err != nil || st.Mode().Perm() != 0o700 {
		t.Fatalf("folder = %v, %v; want 0700", st, err)
	}
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(l.Path()), tempPrefix+"*")); len(left) != 0 {
		t.Fatalf("temporary socket left behind: %v", left)
	}
}

// TestOtherUserIsRefusedBeforeAnyHandler: a peer whose user is not the accepted one is closed inside Accept, so the
// HTTP server never sees it; the next connection from the right user is served. The peer-credential read is replaced
// by a seam because a test cannot connect as another user.
func TestOtherUserIsRefusedBeforeAnyHandler(t *testing.T) {
	dir, lock := newDir(t)
	var next atomic.Value
	next.Store("4242")
	l := mustListen(t, Config{DataDir: dir, Lock: lock, User: "1000", PeerCred: func(*net.UnixConn) (Peer, error) {
		return Peer{User: next.Load().(string)}, nil
	}})
	got := make(chan Peer, 1)
	srv := &http.Server{ConnContext: ConnContext, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, _ := PeerFrom(r.Context())
		got <- p
	})}
	go srv.Serve(l)
	t.Cleanup(func() { srv.Close() })

	c, err := net.Dial("unix", l.Path())
	if err != nil {
		t.Fatal(err)
	}
	c.SetDeadline(time.Now().Add(5 * time.Second))
	c.Write([]byte("GET / HTTP/1.1\r\nHost: x\r\n\r\n"))
	if b, err := io.ReadAll(c); len(b) != 0 {
		t.Fatalf("a refused peer got an answer (%q, %v)", b, err)
	}
	c.Close()
	select {
	case p := <-got:
		t.Fatalf("handler ran for a refused peer: %+v", p)
	default:
	}
	if l.Refused() != 1 {
		t.Fatalf("refused = %d, want 1", l.Refused())
	}

	next.Store("1000")
	resp, err := (&http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", l.Path())
	}}}).Get("http://x/")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if p := <-got; p.User != "1000" || p.Actor() != "local:1000" {
		t.Fatalf("peer = %+v", p)
	}
}

// TestPeerIdentityFailureRefuses: when the kernel read fails, the connection is refused (fail closed).
func TestPeerIdentityFailureRefuses(t *testing.T) {
	dir, lock := newDir(t)
	l := mustListen(t, Config{DataDir: dir, Lock: lock, PeerCred: func(*net.UnixConn) (Peer, error) {
		return Peer{User: currentUser()}, errors.New("no credentials")
	}})
	done := make(chan struct{})
	go func() { l.Accept(); close(done) }()
	c, err := net.Dial("unix", l.Path())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(5 * time.Second))
	if _, err := c.Read(make([]byte, 1)); err == nil {
		t.Fatal("connection stayed open")
	}
	l.Close()
	<-done
	if l.Refused() != 1 {
		t.Fatalf("refused = %d", l.Refused())
	}
}

// TestRealPeerCredentialsAreTheCurrentUser: the platform check reports this process's own user on a real connection.
func TestRealPeerCredentialsAreTheCurrentUser(t *testing.T) {
	dir, lock := newDir(t)
	l := mustListen(t, Config{DataDir: dir, Lock: lock})
	go func() {
		if c, err := net.Dial("unix", l.Path()); err == nil {
			defer c.Close()
			io.Copy(io.Discard, c)
		}
	}()
	c, err := l.Accept()
	if err != nil {
		t.Fatalf("Accept refused the current user: %v", err)
	}
	defer c.Close()
	if p := c.(*Conn).Peer(); p.User != currentUser() {
		t.Fatalf("peer = %+v, want user %s", p, currentUser())
	}
}

// TestStaleSocketIsReplacedButALiveOneIsNot: a leftover socket nobody answers on is replaced under the lock; one
// that answers makes Listen fail with ErrInUse and stays untouched.
func TestStaleSocketIsReplacedButALiveOneIsNot(t *testing.T) {
	dir, lock := newDir(t)
	sock := SocketPath(dir)
	if err := os.Mkdir(filepath.Dir(sock), 0o700); err != nil {
		t.Fatal(err)
	}
	old, err := net.ListenUnix("unix", &net.UnixAddr{Name: sock, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	old.SetUnlinkOnClose(false)
	old.Close() // the file stays: a dead daemon's leftover
	if st, err := os.Lstat(sock); err != nil || st.Mode().Type() != os.ModeSocket {
		t.Fatalf("setup: %v %v", st, err)
	}
	l := mustListen(t, Config{DataDir: dir, Lock: lock})
	if c, err := net.Dial("unix", l.Path()); err != nil {
		t.Fatalf("the replaced socket does not answer: %v", err)
	} else {
		c.Close()
	}
	if _, err := Listen(Config{DataDir: dir, Lock: lock}); !errors.Is(err, ErrInUse) {
		t.Fatalf("second Listen = %v, want ErrInUse", err)
	}
	if c, err := net.Dial("unix", l.Path()); err != nil {
		t.Fatalf("a refused second Listen disturbed the live socket: %v", err)
	} else {
		c.Close()
	}
}

// TestLeftoverTempSocketsAreCleaned: a temporary socket left by a crash between bind and rename is removed.
func TestLeftoverTempSocketsAreCleaned(t *testing.T) {
	dir, lock := newDir(t)
	folder := filepath.Join(dir, DirName)
	if err := os.Mkdir(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	tmp := filepath.Join(folder, tempPrefix+"deadbeef")
	old, err := net.ListenUnix("unix", &net.UnixAddr{Name: tmp, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	old.SetUnlinkOnClose(false)
	old.Close()
	mustListen(t, Config{DataDir: dir, Lock: lock})
	if _, err := os.Lstat(tmp); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("leftover temporary socket still there: %v", err)
	}
}

// TestRefusesWhatIsNotAnOwnSocketOrAPrivateFolder: a regular file at the socket path, a folder open to others, and a
// symlinked folder are all refused, and nothing is deleted or changed.
func TestRefusesWhatIsNotAnOwnSocketOrAPrivateFolder(t *testing.T) {
	t.Run("regular file", func(t *testing.T) {
		dir, lock := newDir(t)
		os.Mkdir(filepath.Join(dir, DirName), 0o700)
		if err := os.WriteFile(SocketPath(dir), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := Listen(Config{DataDir: dir, Lock: lock}); !errors.Is(err, ErrNotOurs) {
			t.Fatalf("err = %v, want ErrNotOurs", err)
		}
		if b, _ := os.ReadFile(SocketPath(dir)); string(b) != "x" {
			t.Fatal("the file was replaced")
		}
	})
	t.Run("open folder", func(t *testing.T) {
		dir, lock := newDir(t)
		if err := os.Mkdir(filepath.Join(dir, DirName), 0o755); err != nil {
			t.Fatal(err)
		}
		os.Chmod(filepath.Join(dir, DirName), 0o755)
		if _, err := Listen(Config{DataDir: dir, Lock: lock}); err == nil {
			t.Fatal("Listen used a folder other users can enter")
		}
	})
	t.Run("symlinked folder", func(t *testing.T) {
		dir, lock := newDir(t)
		elsewhere := t.TempDir()
		if err := os.Symlink(elsewhere, filepath.Join(dir, DirName)); err != nil {
			t.Fatal(err)
		}
		if _, err := Listen(Config{DataDir: dir, Lock: lock}); err == nil {
			t.Fatal("Listen followed a symlinked folder")
		}
		if left, _ := os.ReadDir(elsewhere); len(left) != 0 {
			t.Fatalf("something was created through the link: %v", left)
		}
	})
}

// TestListenNeedsTheLockOfItsDataDir: no lock, or the lock of another directory, is refused.
func TestListenNeedsTheLockOfItsDataDir(t *testing.T) {
	dir, lock := newDir(t)
	other, otherLock := newDir(t)
	if _, err := Listen(Config{DataDir: dir}); err == nil {
		t.Fatal("Listen without a lock")
	}
	if _, err := Listen(Config{DataDir: dir, Lock: otherLock}); err == nil {
		t.Fatal("Listen with the lock of another directory")
	}
	a := mustListen(t, Config{DataDir: dir, Lock: lock})
	b := mustListen(t, Config{DataDir: other, Lock: otherLock})
	if a.Path() == b.Path() {
		t.Fatal("two data directories share a socket")
	}
}

// TestCloseRemovesOnlyItsOwnSocketAndIsIdempotent.
func TestCloseRemovesOnlyItsOwnSocketAndIsIdempotent(t *testing.T) {
	dir, lock := newDir(t)
	l := mustListen(t, Config{DataDir: dir, Lock: lock})
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	if err := l.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if _, err := os.Lstat(l.Path()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("socket still there: %v", err)
	}
	// Something else now sits at the path: a stale listener's Close must leave it alone.
	l2 := mustListen(t, Config{DataDir: dir, Lock: lock})
	os.Remove(l2.Path())
	if err := os.WriteFile(l2.Path(), []byte("other"), 0o600); err != nil {
		t.Fatal(err)
	}
	l2.Close()
	if b, _ := os.ReadFile(l2.Path()); string(b) != "other" {
		t.Fatal("Close removed a file that is not its socket")
	}
}

// TestLongPathIsRefusedClearly: a data directory too deep for a socket address gives ErrPathTooLong.
func TestLongPathIsRefusedClearly(t *testing.T) {
	dir, _ := newDir(t)
	deep := dir
	for len(deep) < 120 {
		deep = filepath.Join(deep, "deeper-folder")
	}
	if err := os.MkdirAll(deep, 0o700); err != nil {
		t.Fatal(err)
	}
	lock, err := datalock.Acquire(deep, datalock.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if _, err := Listen(Config{DataDir: deep, Lock: lock}); !errors.Is(err, ErrPathTooLong) {
		t.Fatalf("err = %v, want ErrPathTooLong", err)
	}
}
