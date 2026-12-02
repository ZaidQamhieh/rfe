//go:build unix

package localclient

import (
	"context"
	"errors"
	"io/fs"
	"net"
	"syscall"

	"github.com/ZaidQamhieh/rfe/agent/internal/localapi"
)

// dial opens the Unix socket of dataDir's daemon.
func dial(ctx context.Context, dataDir string) (net.Conn, error) {
	return (&net.Dialer{Timeout: dialTimeout}).DialContext(ctx, "unix", localapi.SocketPath(dataDir))
}

// socketGone reports whether err means nobody listens at the socket: the file is absent, or it is a leftover that
// refuses connections.
func socketGone(err error) bool {
	return errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ECONNREFUSED)
}
