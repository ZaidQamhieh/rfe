// Package durable makes changes to files and folders survive a crash.
package durable

import (
	"errors"
	"os"
	"runtime"
	"syscall"
)

// SyncDir flushes the entries of dir to stable storage. It does nothing on Windows and
// accepts a file system that cannot sync a directory.
func SyncDir(dir string) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	if err := d.Sync(); err != nil && !errors.Is(err, syscall.EINVAL) {
		return err
	}
	return nil
}
