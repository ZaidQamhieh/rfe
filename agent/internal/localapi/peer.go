// Package localapi serves the agent's local API to the operating-system user the daemon runs as, over a Unix domain
// socket (one per data directory) or, on Windows, a named pipe. Access is decided per connection from the peer's
// identity, never from an address, a header or a token.
//
// On Unix the peer's kernel credentials identify the caller; a peer of another user is closed before any byte is read,
// root included. A request on an accepted connection carries a Peer in its context, which the HTTP layer turns into
// the local-owner principal.
//
// On Windows the caller is identified by impersonation, which needs its first byte to have arrived; that byte is read
// first and replayed to the HTTP server.
package localapi

import (
	"context"
	"path/filepath"
)

const (
	// DirName is the private folder inside the data directory that holds the socket.
	DirName = "local"
	// SocketName is the socket's file name inside DirName.
	SocketName = "api.sock"

	// actorPrefix starts the audit actor and rate-limit key of a local caller.
	actorPrefix = "local:"
)

// Peer is the operating-system user at the other end of a local connection. User is the numeric user id as text
// ("1000" on Unix) or the SID on Windows ("S-1-5-21-..."); PID is the peer process at connect time, 0 when the
// platform does not report it.
type Peer struct {
	User string
	PID  int
}

// Actor is the name the peer is audited and rate-limited under, for example "local:1000".
func (p Peer) Actor() string { return actorPrefix + p.User }

type peerKey struct{}

// WithPeer returns ctx marked with the verified local peer p.
func WithPeer(ctx context.Context, p Peer) context.Context {
	return context.WithValue(ctx, peerKey{}, p)
}

// PeerFrom returns the verified local peer of ctx, or false for a request that did not arrive on the local socket.
func PeerFrom(ctx context.Context) (Peer, bool) {
	p, ok := ctx.Value(peerKey{}).(Peer)
	return p, ok
}

// SocketPath returns the socket path of dataDir, derived from the data directory alone.
func SocketPath(dataDir string) string { return filepath.Join(dataDir, DirName, SocketName) }
