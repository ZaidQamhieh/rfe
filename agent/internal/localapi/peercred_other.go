//go:build unix && !linux && !darwin

package localapi

import (
	"errors"
	"net"
)

// defaultPeerCred refuses every connection, because peers cannot be identified on this platform.
func defaultPeerCred(*net.UnixConn) (Peer, error) {
	return Peer{}, errors.New("peer credentials are not supported on this platform")
}
