package localapi

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
)

var (
	// ErrNotSupported is returned on a platform that has no local transport yet.
	ErrNotSupported = errors.New("the local API is not supported on this platform yet")
	// ErrInUse means something is already listening on the data directory's socket, which is never replaced.
	ErrInUse = errors.New("the local socket is in use by another process")
	// ErrNotOurs means the socket path holds something that is not a socket owned by this user.
	ErrNotOurs = errors.New("refusing to replace a file that is not a socket owned by this user")
	// ErrPathTooLong means the socket path does not fit in a Unix socket address.
	ErrPathTooLong = errors.New("data directory path is too long for a Unix socket address")
)

// refusedLogEvery limits how often a log line about refused peers is written.
const refusedLogEvery = 10 * time.Second

// PeerCredFunc reads the user at the other end of an accepted Unix socket connection; a non-nil error refuses it.
type PeerCredFunc func(*net.UnixConn) (Peer, error)

// acceptedConn is a connection taken in by the platform's transport, with the peer it read; a non-nil credErr means
// the identity could not be established.
type acceptedConn struct {
	conn    net.Conn
	peer    Peer
	credErr error
}

// acceptFunc takes in the next connection of the platform's transport and returns the transport's error when it fails.
type acceptFunc func() (acceptedConn, error)

// endpoint holds the platform's transport listener, the name clients connect to, the socket file to remove on close
// (nil where there is none), and the functions that take in and identify connections.
type endpoint struct {
	ln     net.Listener
	path   string
	ours   os.FileInfo
	accept func(*Listener) acceptFunc
}

// Config describes the listener of one data directory.
type Config struct {
	// DataDir is the agent's data directory; the socket lives under it.
	DataDir string
	// Lock is the data directory lock the caller holds; a nil lock or a lock of another directory is refused.
	Lock *datalock.Lock
	// User is the only peer user accepted; empty means the user this process runs as.
	User string
	// PeerCred reads the peer's identity; nil means the platform's kernel check.
	PeerCred PeerCredFunc
	// Logf receives refusals; nil discards them.
	Logf func(format string, args ...any)
}

// Listener accepts connections on the data directory's socket and hands out only those whose peer user is the accepted one.
type Listener struct {
	ln   net.Listener
	next acceptFunc
	path string
	user string
	logf func(string, ...any)
	ours os.FileInfo // identity of the socket file this listener created, to remove only that one

	refused atomic.Int64
	lastLog atomic.Int64 // unix nanoseconds of the last refusal log line

	closeOnce sync.Once
	closeErr  error
}

// Conn is an accepted connection whose peer passed the check.
type Conn struct {
	net.Conn
	peer Peer
}

// Peer is the verified peer of the connection.
func (c *Conn) Peer() Peer { return c.peer }

// Listen binds the local socket of cfg.DataDir, which the caller must lock, and replaces only a leftover socket of this
// user that nothing answers on; any other file at that path is refused.
func Listen(cfg Config) (*Listener, error) {
	if err := checkSupported(); err != nil {
		return nil, err
	}
	if cfg.Lock == nil {
		return nil, errors.New("localapi: the data directory lock is required")
	}
	dir, err := filepath.EvalSymlinks(cfg.DataDir)
	if err != nil {
		return nil, fmt.Errorf("localapi: data dir: %w", err)
	}
	if abs, aerr := filepath.Abs(dir); aerr == nil {
		dir = abs
	}
	if filepath.Dir(cfg.Lock.Path()) != dir {
		return nil, errors.New("localapi: the lock does not belong to the data directory")
	}
	user := cfg.User
	if user == "" {
		user = currentUser()
	}
	if user == "" {
		return nil, errors.New("localapi: cannot tell which user this process runs as")
	}
	ep, err := bind(dir, user, cfg.PeerCred)
	if err != nil {
		return nil, err
	}
	l := &Listener{ln: ep.ln, path: ep.path, user: user, logf: cfg.Logf, ours: ep.ours}
	if l.logf == nil {
		l.logf = func(string, ...any) {}
	}
	l.next = ep.accept(l)
	return l, nil
}

// Path is the socket file (Windows: the pipe name) clients connect to.
func (l *Listener) Path() string { return l.path }

// Addr is the socket address.
func (l *Listener) Addr() net.Addr { return l.ln.Addr() }

// Accept returns the next connection whose peer is the accepted user; other connections are closed before they are returned.
func (l *Listener) Accept() (net.Conn, error) {
	for {
		a, err := l.next()
		if err != nil {
			return nil, err
		}
		if a.credErr != nil || a.peer.User != l.user {
			a.conn.Close()
			l.noteRefused(a.peer, a.credErr)
			continue
		}
		return &Conn{Conn: a.conn, peer: a.peer}, nil
	}
}

// noteRefused counts a refused connection and rate-limits its log line.
func (l *Listener) noteRefused(peer Peer, err error) {
	n := l.refused.Add(1)
	now := time.Now().UnixNano()
	last := l.lastLog.Load()
	if now-last < int64(refusedLogEvery) || !l.lastLog.CompareAndSwap(last, now) {
		return
	}
	if err != nil {
		l.logf("local API: refused a connection (%d so far): peer identity unavailable: %v", n, err)
		return
	}
	l.logf("local API: refused a connection (%d so far): peer user %s is not the agent's user", n, peer.User)
}

// Refused is how many connections were refused since the listener started.
func (l *Listener) Refused() int64 { return l.refused.Load() }

// Close stops listening and removes the socket file if it is still the one this listener created. It is safe to
// call more than once.
func (l *Listener) Close() error {
	l.closeOnce.Do(func() {
		l.closeErr = l.ln.Close()
		if l.ours != nil {
			if cur, err := os.Lstat(l.path); err == nil && os.SameFile(cur, l.ours) {
				if err := os.Remove(l.path); err != nil && !errors.Is(err, os.ErrNotExist) {
					l.closeErr = errors.Join(l.closeErr, err)
				}
			}
		}
	})
	return l.closeErr
}

// ConnContext marks each request on a connection from this package's listener with the connection's verified peer,
// and leaves other connections unmarked.
func ConnContext(ctx context.Context, c net.Conn) context.Context {
	if lc, ok := c.(*Conn); ok {
		return WithPeer(ctx, lc.peer)
	}
	return ctx
}
