//go:build linux || darwin || freebsd || netbsd || openbsd || dragonfly

package datalock

import (
	"errors"
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

// openLockFile opens the lock file, creating it with mode 0600 when create is set.
// A symlink in its place is refused, the handle is close-on-exec, and the file must be regular.
func openLockFile(path string, create bool) (*os.File, error) {
	flags := unix.O_NOFOLLOW | unix.O_CLOEXEC
	if create {
		flags |= unix.O_RDWR | unix.O_CREAT
	} else {
		flags |= unix.O_RDONLY
	}
	f, err := os.OpenFile(path, flags, lockFileMode)
	if err != nil {
		if errors.Is(err, unix.ELOOP) {
			return nil, fmt.Errorf("%s is a symlink; refusing to lock through it: %w", path, err)
		}
		return nil, err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	if !info.Mode().IsRegular() {
		f.Close()
		return nil, fmt.Errorf("%s is not a regular file", path)
	}
	// The lock file must not have more than one hard link.
	if id, err := identityOf(f); err != nil || id.links > 1 {
		f.Close()
		if err != nil {
			return nil, err
		}
		return nil, fmt.Errorf("%s has %d hard links; refusing to use it as a lock file", path, id.links)
	}
	return f, nil
}

// identityOf returns the device and inode of an open file and its hard link count (fstat).
func identityOf(f *os.File) (fileIdentity, error) {
	var st unix.Stat_t
	for {
		err := unix.Fstat(int(f.Fd()), &st)
		if errors.Is(err, unix.EINTR) {
			continue
		}
		if err != nil {
			return fileIdentity{}, err
		}
		break
	}
	return fileIdentity{id: [2]uint64{uint64(st.Dev), uint64(st.Ino)}, links: uint64(st.Nlink)}, nil
}

// tryLockFile takes an exclusive or shared lock on f without blocking, and returns a would-block error when another holder has it.
func tryLockFile(f *os.File, exclusive bool) error {
	how := unix.LOCK_SH
	if exclusive {
		how = unix.LOCK_EX
	}
	for {
		err := unix.Flock(int(f.Fd()), how|unix.LOCK_NB)
		switch {
		case err == nil:
			return nil
		case errors.Is(err, unix.EINTR):
			continue
		case errors.Is(err, unix.EWOULDBLOCK):
			return errWouldBlock
		default:
			return err
		}
	}
}

// unlockFile releases the lock on f.
func unlockFile(f *os.File) error {
	for {
		err := unix.Flock(int(f.Fd()), unix.LOCK_UN)
		if !errors.Is(err, unix.EINTR) {
			return err
		}
	}
}
