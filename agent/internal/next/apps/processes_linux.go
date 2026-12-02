//go:build linux

package apps

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

// Limits and names of the /proc scan.
const (
	procRoot = "/proc"
	// launchTagVar is set by "gio launch" in the app's environment and inherited
	// by its children, so a whole process tree carries it.
	launchTagVar = "GIO_LAUNCHED_DESKTOP_FILE="
	// maxEnvironBytes bounds how much of a process environment is read.
	maxEnvironBytes = 1 << 20
	// maxStatBytes bounds a stat, comm or cgroup file read.
	maxStatBytes = 8 << 10
	// maxTagBytes bounds a launch tag value.
	maxTagBytes = 4096
	// maxAncestors bounds the parent chain walked to protect the agent's ancestors.
	maxAncestors = 64
	// statStartField is the index of the start time (field 22) in the part of a
	// stat line after the command name's closing parenthesis, whose first
	// element is field 3 (the state). The parent pid is field 4.
	statStartField = 22 - 3
	statPPIDField  = 4 - 3
	systemdComm    = "systemd"
)

// procScanner reads app processes from /proc and signals them through pidfds.
// Its fields are plain values so tests can aim it at a fake /proc tree.
type procScanner struct {
	root             string
	uid              uint32 // only processes of this user are seen
	self             int    // the agent's own pid
	excludeOwnCgroup bool   // leave out processes in the agent's cgroup
	maxTotal         int
}

// newProcScanner returns a scanner for the real /proc and the current process.
func newProcScanner() *procScanner {
	return &procScanner{root: procRoot, uid: uint32(os.Getuid()), self: os.Getpid(), excludeOwnCgroup: false /* gio launches apps inside the agent's own service cgroup */, maxTotal: MaxProcessesTotal}
}

// platformProcesses returns the Linux /proc source.
func platformProcesses() ProcessSource { return newProcScanner() }

// procStat holds the two fields of /proc/<pid>/stat the scanner uses.
type procStat struct {
	ppid  int
	start uint64
}

// readSmall reads at most limit bytes of a file.
func readSmall(path string, limit int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, limit))
}

// parseStat reads the parent pid and start time from a stat line. The command
// name sits in parentheses and may itself hold spaces and parentheses, so the
// fixed fields are counted from after the last ')'.
func parseStat(data []byte) (procStat, bool) {
	i := bytes.LastIndexByte(data, ')')
	if i < 0 {
		return procStat{}, false
	}
	f := strings.Fields(string(data[i+1:]))
	if len(f) <= statStartField {
		return procStat{}, false
	}
	ppid, err1 := strconv.Atoi(f[statPPIDField])
	start, err2 := strconv.ParseUint(f[statStartField], 10, 64)
	if err1 != nil || err2 != nil {
		return procStat{}, false
	}
	return procStat{ppid: ppid, start: start}, true
}

// readStat reads and parses /proc/<pid>/stat.
func (s *procScanner) readStat(pid int) (procStat, bool) {
	data, err := readSmall(filepath.Join(s.root, strconv.Itoa(pid), "stat"), maxStatBytes)
	if err != nil {
		return procStat{}, false
	}
	return parseStat(data)
}

// protectedPIDs is pid 1, the agent and every ancestor of the agent.
func (s *procScanner) protectedPIDs() map[int]bool {
	set := map[int]bool{1: true, s.self: true}
	pid := s.self
	for i := 0; i < maxAncestors && pid > 1; i++ {
		st, ok := s.readStat(pid)
		if !ok {
			break
		}
		set[st.ppid] = true
		pid = st.ppid
	}
	return set
}

// cgroupOf returns the cgroup line of a process ("" when unreadable).
func (s *procScanner) cgroupOf(pid int) string {
	data, err := readSmall(filepath.Join(s.root, strconv.Itoa(pid), "cgroup"), maxStatBytes)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

// launchTag returns the value of the launch variable in the process environment
// when it is an exact, complete environ entry holding an absolute path.
func (s *procScanner) launchTag(pid int) (string, bool) {
	data, err := readSmall(filepath.Join(s.root, strconv.Itoa(pid), "environ"), maxEnvironBytes)
	if err != nil {
		return "", false
	}
	entries := bytes.Split(data, []byte{0})
	entries = entries[:len(entries)-1] // the last piece is empty, or an entry cut by the read limit
	for _, e := range entries {
		v, ok := bytes.CutPrefix(e, []byte(launchTagVar))
		if !ok {
			continue
		}
		if len(v) > maxTagBytes || !filepath.IsAbs(string(v)) {
			return "", false
		}
		return string(v), true
	}
	return "", false
}

// inspect returns the process pid when it belongs to the agent's user, is not
// protected, is not systemd or in the agent's cgroup, and carries a launch tag.
func (s *procScanner) inspect(pid int, protected map[int]bool, ownCgroup string) (Process, bool) {
	if pid <= 1 || protected[pid] {
		return Process{}, false
	}
	dir := filepath.Join(s.root, strconv.Itoa(pid))
	info, err := os.Lstat(dir)
	if err != nil {
		return Process{}, false
	}
	if st, ok := info.Sys().(*syscall.Stat_t); !ok || st.Uid != s.uid {
		return Process{}, false
	}
	comm, err := readSmall(filepath.Join(dir, "comm"), maxStatBytes)
	if err != nil {
		return Process{}, false
	}
	name := strings.TrimSuffix(string(comm), "\n")
	if name == systemdComm {
		return Process{}, false
	}
	st, ok := s.readStat(pid)
	if !ok {
		return Process{}, false
	}
	if s.excludeOwnCgroup && ownCgroup != "" && s.cgroupOf(pid) == ownCgroup {
		return Process{}, false
	}
	tag, ok := s.launchTag(pid)
	if !ok {
		return Process{}, false
	}
	return Process{PID: pid, StartTime: st.start, Name: name, Tag: tag}, true
}

// Scan lists the user's tagged app processes, at most maxTotal of them.
func (s *procScanner) Scan(ctx context.Context) ([]Process, error) {
	entries, err := os.ReadDir(s.root)
	if err != nil {
		return nil, fmt.Errorf("apps: read process table: %w", err)
	}
	protected := s.protectedPIDs()
	own := s.cgroupOf(s.self)
	var out []Process
	for _, e := range entries {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		if p, ok := s.inspect(pid, protected, own); ok {
			out = append(out, p)
			if len(out) >= s.maxTotal {
				break
			}
		}
	}
	return out, nil
}

// Signal sends SIGTERM (SIGKILL when force) to p. It opens a pidfd first, then
// re-checks through /proc that the pid still names the scanned process (same
// user, start time and launch tag, not protected), then signals through the
// pidfd, so a pid recycled at any point cannot be hit. It never falls back to
// kill(2): without pidfd support the process is reported as not available.
func (s *procScanner) Signal(_ context.Context, p Process, force bool) error {
	if p.PID <= 1 {
		return ErrProcessGone
	}
	fd, err := unix.PidfdOpen(p.PID, 0)
	if err != nil {
		if errors.Is(err, unix.ESRCH) || errors.Is(err, unix.ENOSYS) || errors.Is(err, unix.EPERM) || errors.Is(err, unix.EINVAL) {
			return ErrProcessGone
		}
		return fmt.Errorf("apps: pidfd_open: %w", err)
	}
	defer unix.Close(fd)
	cur, ok := s.inspect(p.PID, s.protectedPIDs(), s.cgroupOf(s.self))
	if !ok || cur.StartTime != p.StartTime || cur.Tag != p.Tag {
		return ErrProcessGone
	}
	sig := unix.SIGTERM
	if force {
		sig = unix.SIGKILL
	}
	if err := unix.PidfdSendSignal(fd, sig, nil, 0); err != nil {
		if errors.Is(err, unix.ESRCH) {
			return ErrProcessGone
		}
		return fmt.Errorf("apps: pidfd_send_signal: %w", err)
	}
	return nil
}
