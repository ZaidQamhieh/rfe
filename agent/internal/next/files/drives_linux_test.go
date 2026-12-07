//go:build linux

package files

import (
	"strings"
	"testing"
)

func TestRealMountPoints(t *testing.T) {
	table := strings.Join([]string{
		"/dev/sda1 / ext4 rw 0 0",
		"proc /proc proc rw 0 0",
		"tmpfs /run tmpfs rw 0 0",
		"/dev/sdb1 /mnt/with\\040space ext4 rw 0 0",
		"/dev/sdb1 /mnt/with\\040space ext4 rw 0 0",
		"/dev/sdc1 /data xfs rw 0 0",
		"short line",
	}, "\n")
	got := strings.Join(realMountPoints(strings.NewReader(table)), "|")
	if got != "/mnt/with space|/data" {
		t.Errorf("mount points = %q", got)
	}
}

func TestRealMountPointsSkipsMountsThatCannotFillUp(t *testing.T) {
	table := strings.Join([]string{
		"/dev/nvme0n1p2 / btrfs rw,noatime 0 0",
		"orca-linux.AppImage /tmp/.mount_orca-x fuse.orca-linux.AppImage ro,nosuid,nodev 0 0",
		"/dev/loop3 /snap/core/1 squashfs ro 0 0",
		"/dev/sr0 /run/media/u/DISC iso9660 ro,nosuid 0 0",
		"portal /run/user/1000/doc fuse.portal rw,nosuid 0 0",
		"gvfsd-fuse /run/user/1000/gvfs fuse.gvfsd-fuse rw 0 0",
		"nsfs /run/docker/netns/1 nsfs rw 0 0",
		"/dev/nvme0n1p1 /boot vfat rw,relatime 0 0",
		"/dev/sda1 /mnt/storage ntfs3 rw,noatime 0 0",
	}, "\n")
	got := strings.Join(realMountPoints(strings.NewReader(table)), "|")
	if got != "/boot|/mnt/storage" {
		t.Errorf("mount points = %q, want only the writable disks", got)
	}
}

func TestRealMountPointsKeepsReadOnlyDisksAndUserFuseMounts(t *testing.T) {
	table := strings.Join([]string{
		"/dev/sdb1 /mnt/backup ext4 ro,relatime 0 0",
		"nas:/vol /mnt/nas fuse.sshfs rw,nosuid 0 0",
		"pool /mnt/pool fuse.mergerfs rw 0 0",
	}, "\n")
	got := strings.Join(realMountPoints(strings.NewReader(table)), "|")
	if got != "/mnt/backup|/mnt/nas|/mnt/pool" {
		t.Errorf("mount points = %q, want the backup disk and both user FUSE mounts", got)
	}
}

func TestRealMountPointsSkipsKernelInterfaceMounts(t *testing.T) {
	table := strings.Join([]string{
		"/dev/nvme0n1p2 / btrfs rw 0 0",
		"configfs /sys/kernel/config configfs rw,nosuid 0 0",
		"binfmt_misc /proc/sys/fs/binfmt_misc binfmt_misc rw 0 0",
		"ramfs /run/credentials/x ramfs rw 0 0",
		"rpc_pipefs /var/lib/nfs/rpc_pipefs rpc_pipefs rw 0 0",
		"selinuxfs /sys/fs/selinux selinuxfs rw 0 0",
		"/dev/sda1 /mnt/storage ntfs3 rw 0 0",
	}, "\n")
	got := strings.Join(realMountPoints(strings.NewReader(table)), "|")
	if got != "/mnt/storage" {
		t.Errorf("mount points = %q, want only /mnt/storage", got)
	}
}

func TestPlatformDrivesHasTheRootAsOS(t *testing.T) {
	all, err := platformDrives()
	if err != nil || len(all) == 0 || all[0].Path != "/" || !all[0].IsOS || all[0].TotalBytes <= 0 {
		t.Errorf("platformDrives = %+v, %v", all, err)
	}
}
