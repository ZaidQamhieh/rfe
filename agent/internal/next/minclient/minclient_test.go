package minclient

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// writeRaw puts raw bytes in dir's floor file, bypassing Raise, to model a hand-edited or damaged file.
func writeRaw(t *testing.T, dir, raw string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, File), []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestFloorMissingFileIsCompiled(t *testing.T) {
	dir := t.TempDir()
	if n, err := Read(dir); err != nil || n != 0 {
		t.Fatalf("Read = %d, %v; want 0, nil", n, err)
	}
	if n, err := Effective(dir); err != nil || n != Compiled {
		t.Fatalf("Effective = %d, %v; want %d", n, err, Compiled)
	}
}

func TestFloorRaiseNeverLowers(t *testing.T) {
	dir := t.TempDir()
	for _, step := range []struct{ ask, want int }{{5, 5}, {3, 5}, {5, 5}, {0, 5}, {-4, 5}, {9, 9}, {2, 9}} {
		got, err := Raise(dir, step.ask)
		if err != nil || got != step.want {
			t.Fatalf("Raise(%d) = %d, %v; want %d", step.ask, got, err, step.want)
		}
		if n, _ := Effective(dir); n != step.want {
			t.Fatalf("after Raise(%d) the file gives %d; want %d", step.ask, n, step.want)
		}
	}
}

func TestFloorFileIsPrivateAndLeavesNoTemp(t *testing.T) {
	dir := t.TempDir()
	if _, err := Raise(dir, 4); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(dir, File))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v, %v; want 0600", info.Mode().Perm(), err)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("data dir holds %d entries after a raise; want only %s", len(entries), File)
	}
}

func TestFloorRaiseRefusesAboveLimit(t *testing.T) {
	dir := t.TempDir()
	if _, err := Raise(dir, MaxFloor+1); err == nil {
		t.Fatal("a floor above MaxFloor was accepted")
	}
	if n, _ := Read(dir); n != 0 {
		t.Fatalf("a refused raise left %d in the file", n)
	}
}

func TestFloorCorruptFileIsAnErrorNotALowerFloor(t *testing.T) {
	for name, raw := range map[string]string{
		"not json": "high", "zero": `{"minClientApiVersion":0}`, "negative": `{"minClientApiVersion":-3}`,
		"too big": `{"minClientApiVersion":99999999}`, "wrong type": `{"minClientApiVersion":"7"}`,
		"oversized": `{"minClientApiVersion":4,"pad":"` + strings.Repeat("x", 2000) + `"}`,
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			writeRaw(t, dir, raw)
			if _, err := Read(dir); !errors.Is(err, ErrCorrupt) {
				t.Fatalf("Read error = %v; want ErrCorrupt", err)
			}
			if _, err := Open(dir); !errors.Is(err, ErrCorrupt) {
				t.Fatalf("Open error = %v; want ErrCorrupt", err)
			}
			if _, err := Raise(dir, 8); !errors.Is(err, ErrCorrupt) {
				t.Fatalf("Raise error = %v; want ErrCorrupt", err)
			}
			if got, _ := os.ReadFile(filepath.Join(dir, File)); string(got) != raw {
				t.Fatal("Raise rewrote a corrupt file")
			}
		})
	}
}

func TestFloorSymlinkIsRefused(t *testing.T) {
	dir, other := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(other, "n"), []byte(`{"minClientApiVersion":2}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(other, "n"), filepath.Join(dir, File)); err != nil {
		t.Skip("symlinks unavailable:", err)
	}
	if _, err := Read(dir); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("Read error = %v; want ErrCorrupt", err)
	}
}

// A restore into a new directory, also one made while no daemon runs, must not lower the floor.
func TestFloorCopyHighestCarriesTheFloorForward(t *testing.T) {
	live, restored := t.TempDir(), t.TempDir()
	if _, err := Raise(live, 6); err != nil {
		t.Fatal(err)
	}
	if got, err := CopyHighest(live, restored); err != nil || got != 6 {
		t.Fatalf("CopyHighest = %d, %v; want 6", got, err)
	}
	if n, _ := Read(restored); n != 6 {
		t.Fatalf("restored dir floor = %d; want 6", n)
	}
	// An older copy in the destination (a backup that carried one) never wins over the live floor.
	older := t.TempDir()
	if _, err := Raise(older, 3); err != nil {
		t.Fatal(err)
	}
	if got, err := CopyHighest(live, older); err != nil || got != 6 {
		t.Fatalf("CopyHighest over an older file = %d, %v; want 6", got, err)
	}
	// A newer floor already in the destination is kept.
	newer := t.TempDir()
	if _, err := Raise(newer, 11); err != nil {
		t.Fatal(err)
	}
	if got, err := CopyHighest(live, newer); err != nil || got != 11 {
		t.Fatalf("CopyHighest into a higher file = %d, %v; want 11", got, err)
	}
}

func TestFloorCopyHighestWithNoSourceFileStillPersists(t *testing.T) {
	missingSrc := filepath.Join(t.TempDir(), "gone")
	dst := t.TempDir()
	if got, err := CopyHighest(missingSrc, dst); err != nil || got != Compiled {
		t.Fatalf("CopyHighest = %d, %v; want %d", got, err, Compiled)
	}
	if n, _ := Read(dst); n != Compiled {
		t.Fatalf("destination file = %d; want the compiled floor %d written", n, Compiled)
	}
}

func TestFloorCopyHighestStopsOnACorruptSource(t *testing.T) {
	src, dst := t.TempDir(), t.TempDir()
	writeRaw(t, src, "{")
	if _, err := CopyHighest(src, dst); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("error = %v; want ErrCorrupt", err)
	}
	if _, err := os.Lstat(filepath.Join(dst, File)); !os.IsNotExist(err) {
		t.Fatal("a floor was written although the source was unreadable")
	}
}

func TestFloorLiveViewNeverReportsLess(t *testing.T) {
	dir := t.TempDir()
	if _, err := Raise(dir, 5); err != nil {
		t.Fatal(err)
	}
	f, err := Open(dir)
	if err != nil || f.Get() != 5 {
		t.Fatalf("Open/Get = %v, %v; want 5", f, err)
	}
	if _, err := Raise(dir, 8); err != nil { // the CLI stages a release while the daemon runs
		t.Fatal(err)
	}
	if f.Get() != 8 {
		t.Fatalf("Get = %d after a raise on disk; want 8", f.Get())
	}
	writeRaw(t, dir, `{"minClientApiVersion":2}`) // an older file is put back
	if f.Get() != 8 {
		t.Fatalf("Get = %d after an older file replaced the floor; want 8", f.Get())
	}
	os.Remove(filepath.Join(dir, File))
	if f.Get() != 8 {
		t.Fatalf("Get = %d after the file was removed; want 8", f.Get())
	}
	writeRaw(t, dir, "garbage")
	if f.Get() != 8 {
		t.Fatalf("Get = %d after the file was damaged; want 8", f.Get())
	}
}

func TestFloorConcurrentRaisesKeepTheHighest(t *testing.T) {
	dir := t.TempDir()
	var wg sync.WaitGroup
	for v := 2; v <= 25; v++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := Raise(dir, v); err != nil {
				t.Errorf("Raise(%d): %v", v, err)
			}
		}()
	}
	wg.Wait()
	if n, err := Read(dir); err != nil || n != 25 {
		t.Fatalf("floor = %d, %v; want 25", n, err)
	}
}

func TestFloorStaleLockIsBrokenFreshOneIsRespected(t *testing.T) {
	dir := t.TempDir()
	lock := filepath.Join(dir, File+lockSuffix)
	if err := os.WriteFile(lock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * lockStaleAfter)
	if err := os.Chtimes(lock, old, old); err != nil {
		t.Fatal(err)
	}
	if got, err := Raise(dir, 4); err != nil || got != 4 {
		t.Fatalf("Raise with a stale lock = %d, %v; want 4", got, err)
	}
	if _, err := os.Lstat(lock); !os.IsNotExist(err) {
		t.Fatal("the lock file was left behind")
	}
}

func TestLockFileExcludesAndOnlyOneHolderAtATime(t *testing.T) {
	for name, lock := range map[string]func(string) (func(), error){"platform": lockFile, "portable": lockExcl} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), File+lockSuffix)
			release, err := lock(path)
			if err != nil {
				t.Fatal(err)
			}
			old := lockWait
			lockWait = 150 * time.Millisecond
			defer func() { lockWait = old }()
			if _, err := lock(path); !errors.Is(err, ErrLockBusy) {
				t.Fatalf("a held, fresh lock must be respected: %v", err)
			}
			if name == "portable" {
				if _, err := os.Lstat(path); err != nil {
					t.Fatalf("the holder's fresh lock file was removed: %v", err)
				}
			}
			release()
			release2, err := lock(path)
			if err != nil {
				t.Fatalf("after release: %v", err)
			}
			release2()
			if _, err := os.Lstat(path); !os.IsNotExist(err) {
				t.Fatal("the lock file was left behind")
			}
		})
	}
}

func TestLockExclBreaksOnlyAStaleLockAndReleasesOnlyItsOwn(t *testing.T) {
	path := filepath.Join(t.TempDir(), File+lockSuffix)
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * lockStaleAfter)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	release, err := lockExcl(path)
	if err != nil {
		t.Fatalf("a stale lock must be broken: %v", err)
	}
	// Another process wins the lock after this holder's file went away; this holder's release must not take it.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	release()
	if _, err := os.Lstat(path); err != nil {
		t.Fatalf("release removed a lock it does not own: %v", err)
	}
}

func TestLockFileSerialisesAcrossGoroutines(t *testing.T) {
	path := filepath.Join(t.TempDir(), File+lockSuffix)
	var inside, worst int32
	var wg sync.WaitGroup
	var mu sync.Mutex
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			release, err := lockFile(path)
			if err != nil {
				t.Error(err)
				return
			}
			mu.Lock()
			inside++
			if inside > worst {
				worst = inside
			}
			mu.Unlock()
			time.Sleep(5 * time.Millisecond)
			mu.Lock()
			inside--
			mu.Unlock()
			release()
		}()
	}
	wg.Wait()
	if worst != 1 {
		t.Fatalf("%d holders at once", worst)
	}
}

func TestFloorCachedAnswersFromMemoryUntilTheTimeIsUp(t *testing.T) {
	dir := t.TempDir()
	f, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	old := cacheFor
	cacheFor = time.Hour
	defer func() { cacheFor = old }()
	if got := f.Cached(); got != Compiled {
		t.Fatalf("Cached = %d", got)
	}
	if _, err := Raise(dir, 6); err != nil {
		t.Fatal(err)
	}
	if got := f.Cached(); got != Compiled {
		t.Fatalf("Cached re-read the file inside its cache time: %d", got)
	}
	if got := f.Get(); got != 6 {
		t.Fatalf("Get = %d; want 6", got)
	}
	if got := f.Cached(); got != 6 {
		t.Fatalf("Cached after Get = %d; want 6 (it never reports less than the floor already seen)", got)
	}
	cacheFor = 0
	if _, err := Raise(dir, 8); err != nil {
		t.Fatal(err)
	}
	if got := f.Cached(); got != 8 {
		t.Fatalf("Cached after the time is up = %d; want 8", got)
	}
}

func TestFloorRefusalNamesTheSideToUpdate(t *testing.T) {
	for _, c := range []struct {
		client, agent, floor int
		want                 string
	}{
		{3, 3, 1, ""},       // no raised floor: proceeds
		{2, 3, 1, ""},       // older client, nothing raised: proceeds
		{2, 3, 3, "client"}, // below a raised floor: the client updates
		{1, 3, 2, "client"},
		{3, 3, 3, ""},
		{4, 3, 1, "agent"}, // client newer than the agent: the agent is behind
		{2, 4, 3, "client"},
	} {
		if got := Refusal(c.client, c.agent, c.floor); got != c.want {
			t.Errorf("Refusal(client %d, agent %d, floor %d) = %q; want %q", c.client, c.agent, c.floor, got, c.want)
		}
	}
}
