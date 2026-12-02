//go:build unix

package localapi

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	// dirMode is the mode of the private folder; socketMode is the mode of the socket file.
	dirMode    os.FileMode = 0o700
	socketMode os.FileMode = 0o600
	// maxSocketPath is the longest socket path that fits sun_path on every supported Unix: 108 bytes on Linux, 104
	// on macOS and the BSDs, less the terminating NUL.
	maxSocketPath = 103
	// tempPrefix starts the temporary name a socket is bound under before it is renamed into place.
	tempPrefix = ".l-"
	// probeTimeout bounds the connection attempt that tells a live socket from a leftover.
	probeTimeout = time.Second
)

func checkSupported() error { return nil }

// currentUser is the user this process runs as, as the text of its effective user id.
func currentUser() string { return strconv.Itoa(os.Geteuid()) }

// ownedByMe reports whether fi belongs to this process's effective user.
func ownedByMe(fi os.FileInfo) bool {
	st, ok := fi.Sys().(*syscall.Stat_t)
	return ok && int(st.Uid) == os.Geteuid()
}

// ensurePrivateDir makes sure dir is a real folder (not a link) owned by this user with no access for anyone
// else, creating it with mode 0700 when it is missing.
func ensurePrivateDir(dir string) error {
	fi, err := os.Lstat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		if err := os.Mkdir(dir, dirMode); err != nil {
			return fmt.Errorf("localapi: %w", err)
		}
		if err := os.Chmod(dir, dirMode); err != nil { // the umask may have narrowed it; never widen
			return fmt.Errorf("localapi: %w", err)
		}
		fi, err = os.Lstat(dir)
	}
	if err != nil {
		return fmt.Errorf("localapi: %w", err)
	}
	switch {
	case !fi.IsDir():
		return fmt.Errorf("localapi: %s is not a folder", dir)
	case !ownedByMe(fi):
		return fmt.Errorf("localapi: %s is not owned by this user", dir)
	case fi.Mode().Perm()&0o077 != 0:
		return fmt.Errorf("localapi: %s must not be accessible to other users (mode %o)", dir, fi.Mode().Perm())
	}
	return nil
}

// isOurSocket reports whether fi is a socket file owned by this user.
func isOurSocket(fi os.FileInfo) bool { return fi.Mode().Type() == fs.ModeSocket && ownedByMe(fi) }

// removeLeftoverTemps deletes temporary sockets of this user that a crash left behind.
// The caller holds the data directory lock, so none of them belongs to a live daemon.
func removeLeftoverTemps(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !strings.HasPrefix(e.Name(), tempPrefix) {
			continue
		}
		path := filepath.Join(dir, e.Name())
		if fi, err := os.Lstat(path); err == nil && isOurSocket(fi) {
			os.Remove(path)
		}
	}
}

// checkExisting accepts an empty socket path and a leftover socket of this user that nothing answers on, and refuses anything else.
func checkExisting(path string) error {
	fi, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("localapi: %w", err)
	}
	if !isOurSocket(fi) {
		return fmt.Errorf("%w: %s", ErrNotOurs, path)
	}
	c, err := net.DialTimeout("unix", path, probeTimeout)
	switch {
	case err == nil:
		c.Close()
		return fmt.Errorf("%w: %s", ErrInUse, path)
	case errors.Is(err, syscall.ECONNREFUSED), errors.Is(err, fs.ErrNotExist):
		return nil // nobody listens: a leftover of a dead daemon
	}
	return fmt.Errorf("localapi: cannot tell whether %s is a leftover: %w", path, err)
}

// bind binds the Unix socket of dataDir and reads every peer with cred (the kernel's check when nil).
func bind(dataDir, _ string, cred PeerCredFunc) (*endpoint, error) {
	if cred == nil {
		cred = defaultPeerCred
	}
	ln, ours, err := bindSocket(dataDir)
	if err != nil {
		return nil, err
	}
	return &endpoint{ln: ln, path: SocketPath(dataDir), ours: ours, accept: func(*Listener) acceptFunc {
		return func() (acceptedConn, error) {
			c, err := ln.AcceptUnix()
			if err != nil {
				return acceptedConn{}, err
			}
			peer, credErr := cred(c)
			return acceptedConn{conn: c, peer: peer, credErr: credErr}, nil
		}
	}}, nil
}

// bindSocket creates the socket of an already resolved dataDir and returns the listener
// and the identity of the socket file in place.
func bindSocket(dataDir string) (*net.UnixListener, os.FileInfo, error) {
	dir := filepath.Join(dataDir, DirName)
	final := SocketPath(dataDir)
	var rnd [4]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		return nil, nil, fmt.Errorf("localapi: %w", err)
	}
	tmp := filepath.Join(dir, tempPrefix+hex.EncodeToString(rnd[:]))
	if len(tmp) > maxSocketPath {
		return nil, nil, fmt.Errorf("%w: %s is %d bytes, the limit is %d", ErrPathTooLong, tmp, len(tmp), maxSocketPath)
	}
	if err := ensurePrivateDir(dir); err != nil {
		return nil, nil, err
	}
	removeLeftoverTemps(dir)
	if err := checkExisting(final); err != nil {
		return nil, nil, err
	}
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: tmp, Net: "unix"})
	if err != nil {
		return nil, nil, fmt.Errorf("localapi: %w", err)
	}
	ln.SetUnlinkOnClose(false) // Close must not remove a path that no longer exists under this name
	fail := func(err error) (*net.UnixListener, os.FileInfo, error) {
		ln.Close()
		os.Remove(tmp)
		return nil, nil, err
	}
	// The folder is 0700, so nobody else can reach the socket between bind and chmod.
	if err := os.Chmod(tmp, socketMode); err != nil {
		return fail(fmt.Errorf("localapi: %w", err))
	}
	if err := os.Rename(tmp, final); err != nil {
		return fail(fmt.Errorf("localapi: %w", err))
	}
	fi, err := os.Lstat(final)
	if err != nil {
		return fail(fmt.Errorf("localapi: %w", err))
	}
	return ln, fi, nil
}
