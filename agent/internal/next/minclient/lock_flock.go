//go:build linux || darwin || freebsd || netbsd || openbsd || dragonfly

package minclient

import (
	"os"
	"syscall"
)

// lockFile takes the write lock on path with flock(2) and returns its release function. The operating system drops the lock when its holder dies.
// It retries on the new file when the path was replaced, and gives up after the wait limit.
func lockFile(path string) (func(), error) {
	return waitForLock(func() (func(), error) {
		f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, fileMode)
		if err != nil {
			return nil, err
		}
		err = syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			mine, serr1 := f.Stat()
			now, serr2 := os.Lstat(path)
			if serr1 == nil && serr2 == nil && os.SameFile(mine, now) {
				return func() {
					os.Remove(path)
					syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
					f.Close()
				}, nil
			}
			syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		} else if err != syscall.EWOULDBLOCK && err != syscall.EINTR {
			f.Close()
			return nil, err
		}
		f.Close()
		return nil, errLockHeld
	})
}
