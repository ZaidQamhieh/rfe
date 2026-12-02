package datalock

import (
	"fmt"

	"golang.org/x/sys/unix"
)

// smb2Magic is the statfs type of a Linux SMB3 mount; golang.org/x/sys/unix has no name for it.
const smb2Magic = 0xfe534d42

// networkFSTypes are the statfs magic numbers of file systems that live on another machine.
var networkFSTypes = map[uint32]string{
	unix.NFS_SUPER_MAGIC:  "nfs",
	unix.SMB_SUPER_MAGIC:  "smb",
	unix.CIFS_SUPER_MAGIC: "cifs",
	smb2Magic:             "smb3",
	unix.AFS_SUPER_MAGIC:  "afs",
	unix.CEPH_SUPER_MAGIC: "ceph",
	unix.CODA_SUPER_MAGIC: "coda",
	unix.V9FS_MAGIC:       "9p",
}

// checkLocalFS refuses a directory on a network file system. FUSE mounts are accepted, because a local FUSE
// mount (ntfs-3g, mergerfs) looks the same as a remote one (sshfs).
func checkLocalFS(dir string) error {
	var st unix.Statfs_t
	if err := unix.Statfs(dir, &st); err != nil {
		return fmt.Errorf("statfs %s: %w", dir, err)
	}
	if name, ok := networkFSTypes[uint32(st.Type)]; ok {
		return fmt.Errorf("%w: %s is on %s", ErrNetworkFS, dir, name)
	}
	return nil
}
