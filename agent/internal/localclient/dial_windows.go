//go:build windows

package localclient

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"

	"github.com/ZaidQamhieh/rfe/agent/internal/localapi"
)

// dial opens the named pipe the daemon of dataDir serves for the current user, then checks that the process serving
// the pipe runs as that same user before returning the connection. The pipe is opened at the identification
// impersonation level: the server may read this process's identity, but can never act as it.
func dial(ctx context.Context, dataDir string) (net.Conn, error) {
	name := localapi.OwnPipeName(dataDir)
	if name == "" {
		return nil, errors.New("localclient: cannot read this process's user SID")
	}
	ctx, cancel := context.WithTimeout(ctx, dialTimeout)
	defer cancel()
	conn, err := winio.DialPipeAccessImpLevel(ctx, name, windows.GENERIC_READ|windows.GENERIC_WRITE, winio.PipeImpLevelIdentification)
	if err != nil {
		return nil, err
	}
	if err := verifyServer(conn); err != nil {
		conn.Close()
		return nil, err
	}
	return conn, nil
}

// verifyServer refuses conn unless the process at the server end of the pipe runs as this process's user.
func verifyServer(conn net.Conn) error {
	h, ok := conn.(interface{ Fd() uintptr })
	if !ok {
		return errors.New("localclient: the pipe connection has no handle, so its server cannot be identified; nothing was sent")
	}
	own, err := userSID(windows.GetCurrentProcessToken())
	if err != nil {
		return fmt.Errorf("localclient: cannot read this process's user SID: %w", err)
	}
	server, err := pipeServerSID(windows.Handle(h.Fd()))
	if err != nil {
		return fmt.Errorf("%w: %v", ErrServerOtherUser, err)
	}
	return checkServerSID(server, own)
}

// pipeServerSID is the user SID of the process that created the pipe whose client end is h: it asks the pipe for the
// server's process id, opens that process's token for reading, and returns the token's user.
func pipeServerSID(h windows.Handle) (string, error) {
	var pid uint32
	if err := windows.GetNamedPipeServerProcessId(h, &pid); err != nil {
		return "", fmt.Errorf("GetNamedPipeServerProcessId: %w", err)
	}
	proc, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return "", fmt.Errorf("OpenProcess %d: %w", pid, err)
	}
	defer windows.CloseHandle(proc)
	var tok windows.Token
	if err := windows.OpenProcessToken(proc, windows.TOKEN_QUERY, &tok); err != nil {
		return "", fmt.Errorf("OpenProcessToken %d: %w", pid, err)
	}
	defer tok.Close()
	return userSID(tok)
}

// userSID is the user of token t as the text of its SID.
func userSID(t windows.Token) (string, error) {
	u, err := t.GetTokenUser()
	if err != nil {
		return "", err
	}
	return u.User.Sid.String(), nil
}

// socketGone reports whether err means no daemon serves the pipe: the pipe does not exist.
func socketGone(err error) bool {
	return errors.Is(err, fs.ErrNotExist) || errors.Is(err, windows.ERROR_FILE_NOT_FOUND)
}
