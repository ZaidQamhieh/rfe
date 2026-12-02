//go:build linux

package apps

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

const (
	selfPID     = 900
	ancestorPID = 800
	tagVar      = "GIO_LAUNCHED_DESKTOP_FILE="
)

// fakeProc describes one entry of a fake /proc tree.
type fakeProc struct {
	pid, ppid int
	comm      string
	start     uint64
	environ   []string
	cgroup    string
	badEnv    bool // make environ unreadable (a directory)
}

// writeProc creates root/<pid>/{stat,comm,environ,cgroup}.
func writeProc(t *testing.T, root string, p fakeProc) {
	t.Helper()
	dir := filepath.Join(root, fmt.Sprint(p.pid))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	stat := fmt.Sprintf("%d (%s) S %d%s %d 0 0\n", p.pid, p.comm, p.ppid, strings.Repeat(" 0", 17), p.start)
	files := map[string]string{
		"stat":   stat,
		"comm":   p.comm + "\n",
		"cgroup": "0::" + p.cgroup + "\n",
	}
	for n, c := range files {
		if err := os.WriteFile(filepath.Join(dir, n), []byte(c), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	env := filepath.Join(dir, "environ")
	if p.badEnv {
		if err := os.Mkdir(env, 0o755); err != nil {
			t.Fatal(err)
		}
		return
	}
	if err := os.WriteFile(env, []byte(strings.Join(p.environ, "\x00")+"\x00"), 0o644); err != nil {
		t.Fatal(err)
	}
}

func tagged(ref string) []string { return []string{"HOME=/h", tagVar + ref, "PATH=/bin"} }

func fakeScanner(root string) *procScanner {
	return &procScanner{root: root, uid: uint32(os.Getuid()), self: selfPID, excludeOwnCgroup: true, maxTotal: MaxProcessesTotal}
}

func scanByPID(t *testing.T, s *procScanner) map[int]Process {
	t.Helper()
	ps, err := s.Scan(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	m := map[int]Process{}
	for _, p := range ps {
		m[p.PID] = p
	}
	return m
}

func TestScanNeverListsTheAgentItsAncestorsPID1SystemdOrItsCgroup(t *testing.T) {
	root := t.TempDir()
	const ownCG, otherCG = "/user.slice/rfe.service", "/user.slice/app-editor.scope"
	for _, p := range []fakeProc{
		{pid: 1, ppid: 0, comm: "init", start: 1, environ: tagged(refEditor), cgroup: otherCG},
		{pid: ancestorPID, ppid: 1, comm: "shell", start: 5, environ: tagged(refEditor), cgroup: otherCG},
		{pid: selfPID, ppid: ancestorPID, comm: "rfe", start: 6, environ: tagged(refEditor), cgroup: ownCG},
		{pid: 700, ppid: 1, comm: "systemd", start: 7, environ: tagged(refEditor), cgroup: otherCG},
		{pid: 701, ppid: 1, comm: "sidecar", start: 8, environ: tagged(refEditor), cgroup: ownCG},
		{pid: 702, ppid: 1, comm: "editor", start: 9, environ: tagged(refEditor), cgroup: otherCG},
	} {
		writeProc(t, root, p)
	}
	s := fakeScanner(root)
	got := scanByPID(t, s)
	if len(got) != 1 || got[702].Name != "editor" || got[702].Tag != refEditor || got[702].StartTime != 9 {
		t.Fatalf("scan = %+v, want only pid 702", got)
	}
	s.excludeOwnCgroup = false
	if got := scanByPID(t, s); got[701].PID == 0 || len(got) != 2 {
		t.Fatalf("without the cgroup rule scan = %+v", got)
	}
}

func TestScanParsesStatAfterTheLastParenthesis(t *testing.T) {
	root := t.TempDir()
	writeProc(t, root, fakeProc{pid: selfPID, ppid: 1, comm: "rfe", start: 6, cgroup: "/a"})
	writeProc(t, root, fakeProc{pid: 703, ppid: 1, comm: "we ) ird\x01 (x", start: 4242, environ: tagged(refEditor), cgroup: "/b"})
	got := scanByPID(t, fakeScanner(root))[703]
	if got.StartTime != 4242 {
		t.Fatalf("start time = %d, want 4242 (comm with a parenthesis broke the parse)", got.StartTime)
	}
}

func TestScanTagMustBeAnExactEnvironEntry(t *testing.T) {
	root := t.TempDir()
	writeProc(t, root, fakeProc{pid: selfPID, ppid: 1, comm: "rfe", start: 6, cgroup: "/a"})
	for pid, env := range map[int][]string{
		710: {"X" + tagVar + refEditor},    // suffix of another name
		711: {"NOT_" + tagVar + refEditor}, // longer name
		712: {tagVar + "relative.desktop"}, // not absolute
		713: {"A=" + tagVar + refEditor},   // substring of a value
		714: {"HOME=/h"},                   // no tag
		715: {tagVar + refEditor + ".bak"}, // listed, but only as its own exact value
	} {
		writeProc(t, root, fakeProc{pid: pid, ppid: 1, comm: "p", start: 10, environ: env, cgroup: "/b"})
	}
	writeProc(t, root, fakeProc{pid: 716, ppid: 1, comm: "unreadable", start: 10, badEnv: true, cgroup: "/b"})
	got := scanByPID(t, fakeScanner(root))
	if len(got) != 1 || got[715].Tag != refEditor+".bak" {
		t.Fatalf("scan = %+v, want only pid 715 with its exact tag", got)
	}
}

func TestScanSkipsOtherUsersAndHonoursTheTotalCap(t *testing.T) {
	root := t.TempDir()
	writeProc(t, root, fakeProc{pid: selfPID, ppid: 1, comm: "rfe", start: 6, cgroup: "/a"})
	for pid := 720; pid < 730; pid++ {
		writeProc(t, root, fakeProc{pid: pid, ppid: 1, comm: "p", start: 10, environ: tagged(refEditor), cgroup: "/b"})
	}
	s := fakeScanner(root)
	s.maxTotal = 3
	if got := scanByPID(t, s); len(got) != 3 {
		t.Fatalf("cap: %d processes", len(got))
	}
	s.maxTotal = 100
	s.uid = uint32(os.Getuid()) + 1
	if got := scanByPID(t, s); len(got) != 0 {
		t.Fatalf("another user's processes listed: %+v", got)
	}
}

// startTagged starts a sleeping child that carries the tag.
func startTagged(t *testing.T, ref string) (*exec.Cmd, chan error) {
	t.Helper()
	cmd := exec.Command("sleep", "60")
	cmd.Env = append(os.Environ(), tagVar+ref)
	if err := cmd.Start(); err != nil {
		t.Skipf("cannot start sleep: %v", err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	t.Cleanup(func() { _ = cmd.Process.Kill() }) // a test that already reaped the child leaves done empty
	return cmd, done
}

func realScanner() *procScanner {
	s := newProcScanner()
	s.excludeOwnCgroup = false // the test child shares the test's cgroup
	return s
}

func findProc(t *testing.T, s *procScanner, pid int) Process {
	t.Helper()
	for _, p := range scanByPID(t, s) {
		if p.PID == pid {
			return p
		}
	}
	t.Fatalf("pid %d not found by the real /proc scan", pid)
	return Process{}
}

func alive(pid int) bool { return syscall.Kill(pid, 0) == nil }

func TestSignalOnARealProcessVerifiesBeforeSending(t *testing.T) {
	ref := "/opt/real/" + fmt.Sprint(os.Getpid()) + ".desktop"
	cmd, done := startTagged(t, ref)
	s := realScanner()
	p := findProc(t, s, cmd.Process.Pid)
	if p.Name != "sleep" || p.Tag != ref || p.StartTime == 0 {
		t.Fatalf("process = %+v", p)
	}
	// Simulated PID reuse: start time or tag differs from what the scan saw.
	reused := p
	reused.StartTime++
	wrongTag := p
	wrongTag.Tag = ref + "x"
	for name, bad := range map[string]Process{"start time": reused, "tag": wrongTag} {
		if err := s.Signal(context.Background(), bad, true); !errors.Is(err, ErrProcessGone) {
			t.Fatalf("%s mismatch: err = %v, want ErrProcessGone", name, err)
		}
	}
	time.Sleep(50 * time.Millisecond)
	select {
	case err := <-done:
		t.Fatalf("a mismatching signal ended the process: %v", err)
	default:
	}
	if !alive(p.PID) {
		t.Fatal("process is gone")
	}
	if err := s.Signal(context.Background(), p, false); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("SIGTERM did not end the process")
	}
	if err := s.Signal(context.Background(), p, true); !errors.Is(err, ErrProcessGone) {
		t.Fatalf("signalling a gone process: %v", err)
	}
}

func TestSignalForceKillsWithSIGKILL(t *testing.T) {
	cmd, done := startTagged(t, "/opt/real/force.desktop")
	s := realScanner()
	p := findProc(t, s, cmd.Process.Pid)
	if err := s.Signal(context.Background(), p, true); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		var ee *exec.ExitError
		if !errors.As(err, &ee) || ee.Sys().(syscall.WaitStatus).Signal() != syscall.SIGKILL {
			t.Fatalf("exit = %v, want killed by SIGKILL", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("SIGKILL did not end the process")
	}
}

func TestSignalNeverTargetsTheAgentOrItsAncestors(t *testing.T) {
	s := realScanner()
	for _, pid := range []int{os.Getpid(), os.Getppid(), 1} {
		self := Process{PID: pid, StartTime: 1, Name: "x", Tag: refEditor}
		if err := s.Signal(context.Background(), self, true); !errors.Is(err, ErrProcessGone) {
			t.Fatalf("pid %d: err = %v, want ErrProcessGone", pid, err)
		}
	}
}
