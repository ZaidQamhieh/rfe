//go:build windows

package localapi

import (
	"errors"
	"fmt"
	"io"
	"net"
	"time"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

const (
	// pipeBufferBytes is the size of each direction's buffer of a pipe instance.
	pipeBufferBytes = 64 * 1024
	// handshakeTimeout is how long a new connection may stay silent before it is closed: the caller can only be
	// identified after its first byte arrives.
	handshakeTimeout = 5 * time.Second
	// maxHandshakes bounds the connections waiting for their first byte, so silent clients cannot pile up.
	maxHandshakes = 32
)

var errTooManyHandshakes = errors.New("too many connections waiting for their first byte")

func checkSupported() error { return nil }

// currentUser is the user this process runs as, as the text of its SID; empty when it cannot be read.
func currentUser() string {
	u, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return ""
	}
	return u.User.Sid.String()
}

// OwnPipeName returns the pipe name of dataDir's daemon for the current user, derived from the user's SID;
// it returns "" when the SID cannot be read.
func OwnPipeName(dataDir string) string { return PipeName(currentUser(), dataDir) }

// bind creates the pipe of dataDir for the user with SID userSID, exclusively, rejecting remote clients;
// a non-nil cred is refused.
func bind(dataDir, userSID string, cred PeerCredFunc) (*endpoint, error) {
	if cred != nil {
		return nil, errors.New("localapi: PeerCred does not apply to a Windows pipe")
	}
	sddl, err := pipeSDDL(userSID)
	if err != nil {
		return nil, err
	}
	name := PipeName(userSID, dataDir)
	ln, err := winio.ListenPipe(name, &winio.PipeConfig{
		SecurityDescriptor: sddl,
		InputBufferSize:    pipeBufferBytes,
		OutputBufferSize:   pipeBufferBytes,
	})
	switch {
	case errors.Is(err, windows.ERROR_ALREADY_EXISTS), errors.Is(err, windows.ERROR_ACCESS_DENIED), errors.Is(err, windows.ERROR_PIPE_BUSY):
		return nil, fmt.Errorf("%w: %s: %v", ErrInUse, name, err)
	case err != nil:
		return nil, fmt.Errorf("localapi: %w", err)
	}
	return &endpoint{ln: ln, path: name, accept: func(l *Listener) acceptFunc {
		a := &pipeAcceptor{raw: ln, l: l, ready: make(chan acceptedConn), quit: make(chan struct{}), slots: make(chan struct{}, maxHandshakes)}
		go a.run()
		return a.accept
	}}, nil
}

// pipeAcceptor takes connections from the pipe listener and identifies each one on its own goroutine.
type pipeAcceptor struct {
	raw   net.Listener
	l     *Listener
	ready chan acceptedConn // connections that passed the check
	quit  chan struct{}     // closed when raw stopped; err is set before that
	err   error
	slots chan struct{} // one token per connection waiting for its first byte
}

// run accepts from the pipe until it fails or is closed.
func (a *pipeAcceptor) run() {
	defer close(a.quit)
	for {
		c, err := a.raw.Accept()
		if err != nil {
			a.err = err
			return
		}
		select {
		case a.slots <- struct{}{}:
			go a.identify(c)
		default:
			c.Close()
			a.l.noteRefused(Peer{}, errTooManyHandshakes)
		}
	}
}

// accept hands out the next connection that passed the check.
func (a *pipeAcceptor) accept() (acceptedConn, error) {
	select {
	case c := <-a.ready:
		return c, nil
	case <-a.quit:
		return acceptedConn{}, a.err
	}
}

// identify reads the first byte of c, then the caller's identity, and checks it. A refused or unreadable caller is
// closed and counted; an admitted one is passed on with its first byte put back in front of the stream.
func (a *pipeAcceptor) identify(c net.Conn) {
	defer func() { <-a.slots }()
	peer, first, err := a.read(c)
	if err != nil {
		c.Close()
		a.l.noteRefused(peer, err)
		return
	}
	select {
	case a.ready <- acceptedConn{conn: &replayConn{Conn: c, first: first, pending: true}, peer: peer}:
	case <-a.quit:
		c.Close()
	}
}

// read waits for the first byte, identifies the caller and checks it against the server's user.
func (a *pipeAcceptor) read(c net.Conn) (Peer, byte, error) {
	h, ok := c.(interface{ Fd() uintptr })
	if !ok {
		return Peer{}, 0, errors.New("the pipe connection has no handle")
	}
	if err := c.SetReadDeadline(time.Now().Add(handshakeTimeout)); err != nil {
		return Peer{}, 0, err
	}
	var b [1]byte
	if _, err := io.ReadFull(c, b[:]); err != nil {
		return Peer{}, 0, fmt.Errorf("waiting for the first byte: %w", err)
	}
	if err := c.SetReadDeadline(time.Time{}); err != nil {
		return Peer{}, 0, err
	}
	handle := windows.Handle(h.Fd())
	tok, err := identifyCaller(handle)
	if err != nil {
		return Peer{}, 0, err
	}
	peer := Peer{User: tok.UserSID}
	if err := admitCaller(tok, a.l.user); err != nil {
		return peer, 0, err
	}
	var pid uint32
	if windows.GetNamedPipeClientProcessId(handle, &pid) == nil { // the pid is informational only; 0 when unknown
		peer.PID = int(pid)
	}
	return peer, b[0], nil
}

// replayConn replays one byte already read from the connection before the rest of its stream.
type replayConn struct {
	net.Conn
	first   byte
	pending bool
}

// Read delivers the saved first byte, then reads from the connection.
func (r *replayConn) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if r.pending {
		r.pending = false
		p[0] = r.first
		return 1, nil
	}
	return r.Conn.Read(p)
}
