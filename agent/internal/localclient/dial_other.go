//go:build !unix && !windows

package localclient

import (
	"context"
	"net"
)

// dial always fails: this platform has neither a Unix socket nor a Windows named pipe.
func dial(context.Context, string) (net.Conn, error) { return nil, ErrUnsupported }

func socketGone(error) bool { return false }
