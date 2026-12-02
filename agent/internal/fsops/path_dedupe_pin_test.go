package fsops

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// These tests pin the exact accept/reject behaviour and error texts of the
// path checks that were consolidated into shared helpers: the absolute/NUL/
// Clean preamble of Resolve and resolveEntry, and the archive entry-name
// containment and message checks. They only call existing functions, so they
// must pass unchanged before and after the refactor.

// --- Resolve / resolveEntry preamble (absolute, NUL, Clean) ---

func TestPinJailPathPreamble(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	ops := New([]string{root}, false)
	denyAll := New([]string{root}, false).Jailed(outside)

	const abs = "path is outside allowed root: path must be absolute"
	const nul = "path is outside allowed root: path contains a NUL byte"
	type tc struct {
		name  string
		p     string
		want  string // exact error text for Resolve; "" means accepted
		entry string // resolveEntry text where it differs (it checks the parent dir); "" = same as want
	}
	cases := []tc{
		{"relative", "rel/x", abs, ""},
		{"empty", "", abs, ""},
		{"dot", ".", abs, ""},
		{"dotdot", "..", abs, ""},
		{"leading dotdot", "../x", abs, ""},
		{"NUL before absolute", "\x00" + root, abs, ""},
		{"NUL inside", root + "/a\x00b", nul, ""},
		{"NUL at end", root + "/\x00", nul, ""},
		{"dotdot inside root", root + "/a/../b", "", ""},
		{"trailing separator", root + "/sub/", "", ""},
		{"root itself", root, "", "path is outside allowed root: " + filepath.Dir(root)},
		{"root with trailing separator", root + "/", "", "path is outside allowed root: " + filepath.Dir(root)},
		{"dotdot escapes root", root + "/../x", "path is outside allowed root: " + root + "/../x", "path is outside allowed root: " + filepath.Dir(root)},
		{"absolute dotdot", "/..", "path is outside allowed root: /..", "path is outside allowed root: /"},
		{"sibling with shared prefix", root + "x", "path is outside allowed root: " + root + "x", "path is outside allowed root: " + filepath.Dir(root)},
		{"case variant of root", strings.ToUpper(root) + "/x", "path is outside allowed root: " + strings.ToUpper(root) + "/x", "path is outside allowed root: " + strings.ToUpper(root)},
	}
	if runtime.GOOS != "windows" {
		cases = append(cases,
			tc{"drive letter is relative on linux", `C:\x`, abs, ""},
			tc{"UNC form is relative on linux", `\\server\share\x`, abs, ""},
		)
	}

	funcs := map[string]func(*Ops, string) (string, error){
		"Resolve":      func(o *Ops, p string) (string, error) { return o.Resolve(p) },
		"resolveEntry": func(o *Ops, p string) (string, error) { return o.resolveEntry(p) },
	}
	for fname, fn := range funcs {
		for _, c := range cases {
			want := c.want
			if fname == "resolveEntry" && c.entry != "" {
				want = c.entry
			}
			t.Run(fname+"/"+c.name, func(t *testing.T) {
				_, err := fn(ops, c.p)
				checkPinErr(t, err, want)
			})
		}
		// denyAll is checked before the absolute check, so even a relative
		// path reports the forbidden path itself.
		t.Run(fname+"/denyAll before absolute", func(t *testing.T) {
			_, err := fn(denyAll, "rel/x")
			checkPinErr(t, err, "path is outside allowed root: rel/x")
		})
	}
}

// Symlink-escape behaviour of the two preamble callers: Resolve follows a
// link out of the jail and refuses it; resolveEntry keeps the leaf link.
func TestPinJailSymlinkLeafVersusFollow(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "lnk")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	ops := New([]string{root}, false)

	_, err := ops.Resolve(filepath.Join(root, "lnk", "x"))
	checkPinErr(t, err, "path is outside allowed root: "+filepath.Join(root, "lnk", "x"))

	got, err := ops.resolveEntry(filepath.Join(root, "lnk"))
	if err != nil {
		t.Fatalf("resolveEntry(link) error = %v, want nil", err)
	}
	if got != filepath.Join(root, "lnk") {
		t.Fatalf("resolveEntry(link) = %q, want the link itself", got)
	}
}

// --- Archive entry names: absolute refusal, containment, symlink parents ---

func TestPinArchiveEntryNames(t *testing.T) {
	dest := t.TempDir()
	outside := t.TempDir()
	if err := os.Mkdir(filepath.Join(dest, "dir"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dest, "lnk")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	destPath := &securePath{full: dest, name: ""}

	const esc = "path is outside allowed root: archive entry escapes destination: "
	const abs = "path is outside allowed root: archive entry has an absolute path: "
	const cross = "path is outside allowed root: archive entry path crosses a symlink: "

	type tc struct {
		name string
		n    string
		want string // exact error text; "" means accepted
		full string // expected joined path when accepted
	}
	cases := []tc{
		{"dotdot", "../escape", esc + "../escape", ""},
		{"dotdot after descent", "a/../../escape", esc + "a/../../escape", ""},
		{"deep dotdot", "a/../../../x", esc + "a/../../../x", ""},
		{"posix absolute", "/etc/passwd", abs + "/etc/passwd", ""},
		{"leading backslash", `\abs.txt`, abs + `\abs.txt`, ""},
		{"UNC backslash", `\\server\share\x.txt`, abs + `\\server\share\x.txt`, ""},
		{"drive backslash", `C:\Windows\x.txt`, abs + `C:\Windows\x.txt`, ""},
		{"drive slash", "C:/x.txt", abs + "C:/x.txt", ""},
		{"drive relative", "c:x.txt", abs + "c:x.txt", ""},
		{"empty name is destination", "", "", dest},
		{"dot name is destination", ".", "", dest},
		{"trailing separator", "dir/", "", filepath.Join(dest, "dir")},
		{"inner dot", "dir/./b.txt", "", filepath.Join(dest, "dir", "b.txt")},
		{"dotdot inside", "dir/../b.txt", "", filepath.Join(dest, "b.txt")},
		{"dotdot-prefixed name", "..x", "", filepath.Join(dest, "..x")},
		{"missing parents", "new/deep/x.txt", "", filepath.Join(dest, "new", "deep", "x.txt")},
		{"symlink parent", "lnk/x.txt", cross + "lnk/x.txt", ""},
		{"symlink leaf", "lnk", cross + "lnk", ""},
	}
	if runtime.GOOS == "linux" {
		// Case-sensitive filesystem: a case variant of the link is a new name.
		cases = append(cases, tc{"symlink case variant", "LNK/x.txt", "", filepath.Join(dest, "LNK", "x.txt")})
	}
	if runtime.GOOS != "windows" {
		// Backslashes are ordinary name bytes on POSIX.
		cases = append(cases, tc{"backslash dotdot is literal", `..\..\x`, "", filepath.Join(dest, `..\..\x`)})
	}

	for _, c := range cases {
		t.Run("safeJoinSecure/"+c.name, func(t *testing.T) {
			got, err := safeJoinSecure(destPath, c.n)
			if c.want == "" {
				if err != nil {
					t.Fatalf("safeJoinSecure(%q) error = %v, want nil", c.n, err)
				}
				if got.full != c.full {
					t.Fatalf("safeJoinSecure(%q).full = %q, want %q", c.n, got.full, c.full)
				}
				return
			}
			checkPinErr(t, err, c.want)
		})
	}

	// safeJoin is the containment core used by safeJoinSecure; its own
	// messages must not change either.
	for _, c := range cases {
		// Absolute names are refused by checkEntryNameNotAbsolute before
		// safeJoin runs, so they are covered by safeJoinSecure only.
		if strings.HasPrefix(c.want, abs) {
			continue
		}
		t.Run("safeJoin/"+c.name, func(t *testing.T) {
			got, err := safeJoin(dest, c.n)
			if c.want == "" {
				if err != nil {
					t.Fatalf("safeJoin(%q) error = %v, want nil", c.n, err)
				}
				if got != c.full {
					t.Fatalf("safeJoin(%q) = %q, want %q", c.n, got, c.full)
				}
				return
			}
			checkPinErr(t, err, c.want)
		})
	}

	// Refusals that come from the OS (a NUL byte) are not ErrForbidden and
	// must stay that way.
	t.Run("safeJoinSecure/NUL byte is an OS error", func(t *testing.T) {
		_, err := safeJoinSecure(destPath, "a\x00b")
		if err == nil || errors.Is(err, ErrForbidden) {
			t.Fatalf("safeJoinSecure(NUL) error = %v, want a non-forbidden error", err)
		}
	})
}

func TestPinArchiveAbsoluteNameMessages(t *testing.T) {
	for _, n := range []string{"/x", `\x`, `\\h\s\x`, "C:x", "c:/x"} {
		err := checkEntryNameNotAbsolute(n)
		checkPinErr(t, err, "path is outside allowed root: archive entry has an absolute path: "+n)
	}
}

// checkPinErr asserts err is ErrForbidden with the exact text want, or nil
// when want is empty.
func checkPinErr(t *testing.T, err error, want string) {
	t.Helper()
	if want == "" {
		if err != nil {
			t.Fatalf("error = %v, want nil", err)
		}
		return
	}
	if err == nil {
		t.Fatalf("error = nil, want %q", want)
	}
	if !errors.Is(err, ErrForbidden) {
		t.Fatalf("error %v does not wrap ErrForbidden", err)
	}
	if err.Error() != want {
		t.Fatalf("error text = %q, want %q", err.Error(), want)
	}
}
