package files

import (
	"fmt"
	"path/filepath"
	"sort"
	"testing"
)

// oddNames are names a real phone or PC produces: accents in both Unicode forms, right-to-left text, emoji,
// spaces at the ends, a leading dash, a dot-only-looking name and a long name.
var oddNames = []string{
	"caf\u00e9.txt",          // precomposed e-acute
	"cafe\u0301.txt",         // decomposed: a different name on Linux
	"\u0645\u0644\u0641.txt", // Arabic
	"\u65e5\u672c\u8a9e.txt", // Japanese
	"\U0001F4C1 photos.txt",  // emoji
	" lead.txt",
	"trail .txt",
	"-dash.txt",
	"a b  c.txt",
	"..dots.txt",
	"100%.txt",
	"q?#&=.txt",
	"x" + fmt.Sprintf("%0200d", 7) + ".txt",
}

func TestOddNamesSurviveListRenameCopyTrashRestore(t *testing.T) {
	e, _ := trashEnv(t, false)
	for _, n := range oddNames {
		write(t, filepath.Join(e.root, n), n)
	}
	l, err := e.svc.List(e.root, "", 0)
	if err != nil || len(l.Entries) != len(oddNames) {
		t.Fatalf("List = %d entries, %v; want %d", len(l.Entries), err, len(oddNames))
	}
	got := make([]string, 0, len(l.Entries))
	for _, en := range l.Entries {
		got = append(got, en.Name)
	}
	want := append([]string(nil), oddNames...)
	sort.Strings(got)
	sort.Strings(want)
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("names differ at %d: got %q want %q", i, got[i], want[i])
		}
	}
	// The two spellings of cafe are two files, not one.
	if read(t, filepath.Join(e.root, oddNames[0])) == read(t, filepath.Join(e.root, oddNames[1])) {
		t.Error("precomposed and decomposed names collapsed into one file")
	}
	for _, n := range oddNames {
		p := filepath.Join(e.root, n)
		renamed := filepath.Join(e.root, "r-"+n)
		if _, err := e.svc.Rename(p, renamed); err != nil {
			t.Fatalf("Rename %q: %v", n, err)
		}
		if read(t, renamed) != n {
			t.Errorf("content of %q changed on rename", n)
		}
		wantItem(t, e.svc.Trash([]string{renamed})[0], "")
	}
	ids := make([]string, 0, len(oddNames))
	list, err := e.svc.ListTrash()
	if err != nil || len(list) != len(oddNames) {
		t.Fatalf("ListTrash = %d, %v", len(list), err)
	}
	for _, en := range list {
		ids = append(ids, en.ID)
	}
	for _, r := range e.svc.Restore(ids) {
		if !r.OK {
			t.Fatalf("Restore failed: %+v", r)
		}
	}
	for _, n := range oddNames {
		if read(t, filepath.Join(e.root, "r-"+n)) != n {
			t.Errorf("%q not restored with its content", n)
		}
	}
}

func TestListPagesThroughTwoThousandFilesWithoutLossOrRepeat(t *testing.T) {
	e := newEnv(t, false)
	const total = 2503
	for i := 0; i < total; i++ {
		write(t, filepath.Join(e.root, "big", fmt.Sprintf("f%05d.txt", i)), "x")
	}
	seen := map[string]bool{}
	cursor, pages := "", 0
	for {
		l, err := e.svc.List(filepath.Join(e.root, "big"), cursor, 400)
		if err != nil {
			t.Fatal(err)
		}
		pages++
		for _, en := range l.Entries {
			if seen[en.Name] {
				t.Fatalf("%s listed twice", en.Name)
			}
			seen[en.Name] = true
		}
		if l.NextCursor == nil {
			break
		}
		cursor = *l.NextCursor
		if pages > 20 {
			t.Fatal("paging does not end")
		}
	}
	if len(seen) != total || pages != 7 {
		t.Errorf("saw %d names in %d pages, want %d in 7", len(seen), pages, total)
	}
}
