//go:build linux

package localapi

import (
	"errors"
	"fmt"
	"net"
	"strconv"

	"golang.org/x/sys/unix"
)

// defaultPeerCred reads the peer's user and process ID from the kernel (SO_PEERCRED).
func defaultPeerCred(c *net.UnixConn) (Peer, error) {
	raw, err := c.SyscallConn()
	if err != nil {
		return Peer{}, fmt.Errorf("peer credentials: %w", err)
	}
	var cred *unix.Ucred
	var sockErr error
	if err := raw.Control(func(fd uintptr) {
		cred, sockErr = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
	}); err != nil {
		return Peer{}, fmt.Errorf("peer credentials: %w", err)
	}
	if sockErr != nil {
		return Peer{}, fmt.Errorf("peer credentials: %w", sockErr)
	}
	if cred == nil {
		return Peer{}, errors.New("peer credentials: none returned")
	}
	return Peer{User: strconv.FormatUint(uint64(cred.Uid), 10), PID: int(cred.Pid)}, nil
}
