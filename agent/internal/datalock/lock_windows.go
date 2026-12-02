package datalock

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

// lockOffset is the position of the one locked byte.
// It lies past the pid text at the start of the file.
const lockOffset = 1 << 30

// openLockFile opens the lock file with a handle that child processes do not inherit, creating it when create is set.
// A reparse point such as a symlink or junction in its place is refused, and other processes may open the file.
func openLockFile(path string, create bool) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	access := uint32(windows.GENERIC_READ)
	disposition := uint32(windows.OPEN_EXISTING)
	if create {
		access |= windows.GENERIC_WRITE
		disposition = windows.OPEN_ALWAYS
	}
	// A nil SecurityAttributes means the handle is not inheritable.
	h, err := windows.CreateFile(name, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, disposition, windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		windows.CloseHandle(h)
		return nil, err
	}
	if info.FileAttributes&(windows.FILE_ATTRIBUTE_REPARSE_POINT|windows.FILE_ATTRIBUTE_DIRECTORY) != 0 {
		windows.CloseHandle(h)
		return nil, fmt.Errorf("%s is a symlink or directory; refusing to lock it", path)
	}
	if info.NumberOfLinks > 1 {
		windows.CloseHandle(h)
		return nil, fmt.Errorf("%s has %d hard links; refusing to use it as a lock file", path, info.NumberOfLinks)
	}
	return os.NewFile(uintptr(h), path), nil
}

// identityOf returns the volume and file index of an open file and its hard link count.
func identityOf(f *os.File) (fileIdentity, error) {
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &info); err != nil {
		return fileIdentity{}, err
	}
	index := uint64(info.FileIndexHigh)<<32 | uint64(info.FileIndexLow)
	return fileIdentity{id: [2]uint64{uint64(info.VolumeSerialNumber), index}, links: uint64(info.NumberOfLinks)}, nil
}

// overlappedAt builds the OVERLAPPED structure that places the one-byte lock range.
func overlappedAt() *windows.Overlapped {
	return &windows.Overlapped{Offset: lockOffset}
}

// tryLockFile takes an exclusive or shared byte-range lock on f without blocking, and returns a would-block error when another handle holds it.
func tryLockFile(f *os.File, exclusive bool) error {
	flags := uint32(windows.LOCKFILE_FAIL_IMMEDIATELY)
	if exclusive {
		flags |= windows.LOCKFILE_EXCLUSIVE_LOCK
	}
	err := windows.LockFileEx(windows.Handle(f.Fd()), flags, 0, 1, 0, overlappedAt())
	if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
		return errWouldBlock
	}
	return err
}

// unlockFile releases the byte-range lock on f.
func unlockFile(f *os.File) error {
	return windows.UnlockFileEx(windows.Handle(f.Fd()), 0, 1, 0, overlappedAt())
}

// checkLocalFS returns an error for a directory on a remote drive or a UNC path (\\server\share).
// A drive mapped to a local path by other means is treated as local.
func checkLocalFS(dir string) error {
	const (
		extendedPrefix = "\\\\?\\"
		devicePrefix   = "\\\\.\\"
		uncPrefix      = "\\\\?\\UNC\\"
		sharePrefix    = "\\\\"
	)
	vol := filepath.VolumeName(dir)
	isShare := strings.HasPrefix(vol, sharePrefix) && !strings.HasPrefix(vol, extendedPrefix) && !strings.HasPrefix(vol, devicePrefix)
	if strings.HasPrefix(vol, uncPrefix) || isShare {
		return fmt.Errorf("%w: %s is a network path", ErrNetworkFS, dir)
	}
	if len(vol) >= 2 && vol[1] == ':' {
		root, err := windows.UTF16PtrFromString(vol[:2] + "\\")
		if err != nil {
			return err
		}
		if windows.GetDriveType(root) == windows.DRIVE_REMOTE {
			return fmt.Errorf("%w: %s is on a remote drive", ErrNetworkFS, dir)
		}
	}
	return nil
}
