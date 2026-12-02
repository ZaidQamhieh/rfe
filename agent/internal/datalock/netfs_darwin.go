package datalock

import (
	"fmt"

	"golang.org/x/sys/unix"
)

// networkFSNames are the macOS file system type names that live on another machine.
var networkFSNames = map[string]bool{"nfs": true, "smbfs": true, "afpfs": true, "webdav": true, "cifs": true}

// checkLocalFS refuses a directory on a network file system, by the type name statfs reports.
func checkLocalFS(dir string) error {
	var st unix.Statfs_t
	if err := unix.Statfs(dir, &st); err != nil {
		return fmt.Errorf("statfs %s: %w", dir, err)
	}
	if name := unix.ByteSliceToString(st.Fstypename[:]); networkFSNames[name] {
		return fmt.Errorf("%w: %s is on %s", ErrNetworkFS, dir, name)
	}
	return nil
}
