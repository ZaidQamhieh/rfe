package apps

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var pngBytes = []byte("\x89PNG\r\n\x1a\nfake")

type fakeIcons struct {
	got  []string
	icon Icon
	err  error
}

func (f *fakeIcons) Icon(_ context.Context, name string) (Icon, error) {
	f.got = append(f.got, name)
	return f.icon, f.err
}

func iconRig(t *testing.T, icons *fakeIcons, icon string) *rig {
	t.Helper()
	return newRig(t, func(c *Config) {
		c.Icons = icons
		c.Lister = &fakeLister{platform: PlatformLinux, apps: []Listing{
			{App: App{ID: idLaunchable, Name: "Editor", Icon: icon, Launchable: true}, Ref: hostRef},
			{App: App{ID: idListedOnly, Name: "Viewer"}, Ref: hostRef},
		}}
	})
}

func TestIconReturnsTheThemeIconOfAListedApp(t *testing.T) {
	icons := &fakeIcons{icon: Icon{Data: pngBytes, ContentType: "image/png"}}
	r := iconRig(t, icons, "editor")
	got, err := r.svc.Icon(context.Background(), device("d1", true, false), anyPolicy, idLaunchable)
	if err != nil {
		t.Fatal(err)
	}
	if string(got.Data) != string(pngBytes) || got.ContentType != "image/png" {
		t.Fatalf("icon = %+v", got)
	}
	if len(icons.got) != 1 || icons.got[0] != "editor" {
		t.Fatalf("source asked for %v, want [editor]", icons.got)
	}
}

func TestIconNeedsViewApps(t *testing.T) {
	icons := &fakeIcons{icon: Icon{Data: pngBytes, ContentType: "image/png"}}
	r := iconRig(t, icons, "editor")
	_, err := r.svc.Icon(context.Background(), device("d1", false, true), anyPolicy, idLaunchable)
	if e := asError(t, err); e.Status != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", e.Status)
	}
	if len(icons.got) != 0 {
		t.Fatal("the icon source ran for a device without ViewApps")
	}
}

func TestIconRefusesAnythingButAnOpaqueID(t *testing.T) {
	r := iconRig(t, &fakeIcons{}, "editor")
	for _, id := range []string{"", "../etc/passwd", "app_zz", "editor"} {
		_, err := r.svc.Icon(context.Background(), device("d1", true, false), anyPolicy, id)
		if e := asError(t, err); e.Code != CodeBadAppID {
			t.Errorf("id %q: code = %s, want %s", id, e.Code, CodeBadAppID)
		}
	}
}

func TestIconUnknownAppAndMissingIconAreNotFound(t *testing.T) {
	icons := &fakeIcons{err: ErrNoIcon}
	r := iconRig(t, icons, "editor")
	cases := map[string]string{
		makeID(linuxIDDomain, "gone.desktop"): CodeNotFound,         // not listed
		idListedOnly:                          CodeIconNotAvailable, // no icon name
		idLaunchable:                          CodeIconNotAvailable, // source has none
	}
	for id, code := range cases {
		_, err := r.svc.Icon(context.Background(), device("d1", true, false), anyPolicy, id)
		e := asError(t, err)
		if e.Code != code || e.Status != http.StatusNotFound {
			t.Errorf("id %s: got %s/%d, want %s/404", id, e.Code, e.Status, code)
		}
	}
}

func TestIconHasItsOwnBudget(t *testing.T) {
	r := newRig(t, func(c *Config) { c.IconAttempts = 2; c.Icons = &fakeIcons{err: ErrNoIcon} })
	p := device("d1", true, false)
	for i := 0; i < 2; i++ {
		_, _ = r.svc.Icon(context.Background(), p, anyPolicy, idLaunchable)
	}
	_, err := r.svc.Icon(context.Background(), p, anyPolicy, idLaunchable)
	if e := asError(t, err); e.Code != CodeCatalogRateLimited {
		t.Fatalf("code = %s, want rate limited", e.Code)
	}
}

func testIcons(t *testing.T) (*xdgIcons, string) {
	t.Helper()
	dir := t.TempDir()
	return &xdgIcons{dirs: []string{dir}}, dir
}

func TestXDGIconsPreferABigPNGOverASmallOne(t *testing.T) {
	x, dir := testIcons(t)
	writeFile(t, dir, "icons/hicolor/16x16/apps/foo.png", "small")
	writeFile(t, dir, "icons/hicolor/128x128/apps/foo.png", "medium")
	writeFile(t, dir, "icons/hicolor/512x512/apps/foo.png", "huge")
	got, err := x.Icon(context.Background(), "foo")
	if err != nil {
		t.Fatal(err)
	}
	if string(got.Data) != "medium" || got.ContentType != "image/png" {
		t.Fatalf("icon = %q %s, want the 128px png", got.Data, got.ContentType)
	}
}

func TestXDGIconsFallBackToSVGThenPixmaps(t *testing.T) {
	x, dir := testIcons(t)
	writeFile(t, dir, "icons/breeze/scalable/apps/vec.svg", "<svg/>")
	got, err := x.Icon(context.Background(), "vec")
	if err != nil || got.ContentType != "image/svg+xml" || string(got.Data) != "<svg/>" {
		t.Fatalf("svg: %+v, %v", got, err)
	}
	writeFile(t, dir, "pixmaps/old.png", "pix")
	got, err = x.Icon(context.Background(), "old")
	if err != nil || string(got.Data) != "pix" {
		t.Fatalf("pixmap: %+v, %v", got, err)
	}
}

func TestXDGIconsRefuseUnsafeNamesMissingAndOversizedFiles(t *testing.T) {
	x, dir := testIcons(t)
	writeFile(t, dir, "secret.png", "nope")
	writeFile(t, dir, "icons/hicolor/48x48/apps/big.png", strings.Repeat("x", maxIconBytes+1))
	for _, name := range []string{"", "../secret", "a/b", ".hidden", "nothere", "big"} {
		if _, err := x.Icon(context.Background(), name); !errors.Is(err, ErrNoIcon) {
			t.Errorf("name %q: err = %v, want ErrNoIcon", name, err)
		}
	}
}

func TestXDGIconsIgnoreANonRegularFile(t *testing.T) {
	x, dir := testIcons(t)
	if err := os.MkdirAll(filepath.Join(dir, "icons/hicolor/48x48/apps/dir.png"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := x.Icon(context.Background(), "dir"); !errors.Is(err, ErrNoIcon) {
		t.Fatalf("err = %v, want ErrNoIcon", err)
	}
}
