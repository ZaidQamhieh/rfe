package hostupdate

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/minclient"
)

// floorCfg is the fixture's Config with a fresh, empty data dir for the floor file.
func floorCfg(f *fixture) (Config, string) {
	cfg := f.cfg()
	cfg.DataDir = f.t.TempDir()
	return cfg, cfg.DataDir
}

// signFloor signs a release of version v (served archive f.ar) that asks for the given floor.
func signFloor(f *fixture, v string, floor int, key ed25519.PrivateKey) {
	rel := f.release(v, f.ar)
	rel.MinClientAPI = floor
	f.sign(rel, key)
}

func mustRead(t *testing.T, dir string, want int) {
	t.Helper()
	if got, err := minclient.Read(dir); err != nil || got != want {
		t.Fatalf("floor in %s = %d, %v; want %d", dir, got, err, want)
	}
}

func TestStageRaisesMinClientFloor(t *testing.T) {
	f := newFixture(t, testVersion, false)
	signFloor(f, testVersion, 5, f.primaryPriv)
	cfg, data := floorCfg(f)
	if _, err := Check(context.Background(), cfg); err != nil {
		t.Fatal(err)
	}
	mustRead(t, data, 0) // Check writes nothing
	if _, err := Stage(context.Background(), cfg); err != nil {
		t.Fatalf("Stage: %v", err)
	}
	mustRead(t, data, 5)
}

func TestStageWithoutFloorWritesNothing(t *testing.T) {
	f := newFixture(t, testVersion, false)
	cfg, data := floorCfg(f)
	if _, err := Stage(context.Background(), cfg); err != nil {
		t.Fatalf("Stage: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(data, minclient.File)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("floor file exists after a manifest without a floor: %v", err)
	}
}

func TestAlreadyStagedPathRaisesFloor(t *testing.T) {
	f := newFixture(t, testVersion, false)
	cfg, data := floorCfg(f)
	if _, err := Stage(context.Background(), cfg); err != nil {
		t.Fatal(err)
	}
	mustRead(t, data, 0)
	signFloor(f, testVersion, 4, f.primaryPriv)
	res, err := Stage(context.Background(), cfg)
	if err != nil || !res.AlreadyStaged {
		t.Fatalf("second Stage = %+v, %v", res, err)
	}
	mustRead(t, data, 4)
}

func TestReplayedManifestDoesNotLowerFloor(t *testing.T) {
	f := newFixture(t, testVersion, false)
	signFloor(f, testVersion, 5, f.primaryPriv)
	cfg, data := floorCfg(f)
	if _, err := Stage(context.Background(), cfg); err != nil {
		t.Fatal(err)
	}
	t.Run("same version, lower floor", func(t *testing.T) {
		signFloor(f, testVersion, 2, f.primaryPriv)
		if res, err := Stage(context.Background(), cfg); err != nil || !res.AlreadyStaged {
			t.Fatalf("Stage = %+v, %v", res, err)
		}
		mustRead(t, data, 5)
	})
	t.Run("same version, no floor", func(t *testing.T) {
		f.sign(f.release(testVersion, f.ar), f.primaryPriv)
		if _, err := Stage(context.Background(), cfg); err != nil {
			t.Fatal(err)
		}
		mustRead(t, data, 5)
	})
	t.Run("older release is refused and changes nothing", func(t *testing.T) {
		older := cfg
		older.Installed = testVersion
		signFloor(f, "1.0.5", 2, f.primaryPriv)
		if _, err := Stage(context.Background(), older); !errors.Is(err, ErrDowngrade) {
			t.Fatalf("Stage error = %v, want ErrDowngrade", err)
		}
		mustRead(t, data, 5)
	})
}

func TestFloorOutOfRangeRefused(t *testing.T) {
	good := `{"version":"1.2.3","released":"2026-01-02T03:04:05Z","min_client_api":%d,"bundles":[{"goos":"linux","goarch":"amd64","url":"https://x/y","size":10,"sha256":"` + strings.Repeat("ab", 32) + `"}]}`
	for _, n := range []int{0, 1, minclient.MaxFloor} {
		r, err := ParseRelease([]byte(fmt.Sprintf(good, n)))
		if err != nil || r.MinClientAPI != n {
			t.Errorf("floor %d: %+v, %v", n, r, err)
		}
	}
	for _, n := range []int{-1, minclient.MaxFloor + 1} {
		if _, err := ParseRelease([]byte(fmt.Sprintf(good, n))); !errors.Is(err, ErrBadManifest) {
			t.Errorf("floor %d: err = %v, want ErrBadManifest", n, err)
		}
	}
	f := newFixture(t, testVersion, false)
	signFloor(f, testVersion, minclient.MaxFloor+1, f.primaryPriv)
	cfg, data := floorCfg(f)
	mustFail(t, f, cfg, ErrBadManifest)
	mustRead(t, data, 0)
}

func TestBadSignatureRaisesNothing(t *testing.T) {
	f := newFixture(t, testVersion, false)
	_, other, _ := ed25519.GenerateKey(rand.Reader)
	signFloor(f, testVersion, 9, other)
	cfg, data := floorCfg(f)
	mustFail(t, f, cfg, ErrBadSignature)
	mustRead(t, data, 0)
	// A genuine manifest with the field changed after signing is a bad signature too.
	f2 := newFixture(t, testVersion, false)
	signFloor(f2, testVersion, 2, f2.primaryPriv)
	f2.manifest = []byte(strings.Replace(string(f2.manifest), `"min_client_api":2`, `"min_client_api":9`, 1))
	cfg2, data2 := floorCfg(f2)
	mustFail(t, f2, cfg2, ErrBadSignature)
	mustRead(t, data2, 0)
}

func TestFailureToRaiseFailsTheStage(t *testing.T) {
	t.Run("no data dir configured", func(t *testing.T) {
		f := newFixture(t, testVersion, false)
		signFloor(f, testVersion, 3, f.primaryPriv)
		cfg := f.cfg()
		if _, err := Stage(context.Background(), cfg); !errors.Is(err, ErrConfig) {
			t.Fatalf("Stage error = %v, want ErrConfig", err)
		}
	})
	t.Run("corrupt floor file", func(t *testing.T) {
		f := newFixture(t, testVersion, false)
		signFloor(f, testVersion, 3, f.primaryPriv)
		cfg, data := floorCfg(f)
		os.WriteFile(filepath.Join(data, minclient.File), []byte("junk"), 0o600)
		_, err := Stage(context.Background(), cfg)
		var te *Error
		if !errors.Is(err, minclient.ErrCorrupt) || !errors.As(err, &te) || te.Op != "floor" {
			t.Fatalf("Stage error = %v, want a floor error wrapping ErrCorrupt", err)
		}
	})
	t.Run("data dir missing, already staged", func(t *testing.T) {
		f := newFixture(t, testVersion, false)
		cfg, data := floorCfg(f)
		if _, err := Stage(context.Background(), cfg); err != nil {
			t.Fatal(err)
		}
		signFloor(f, testVersion, 3, f.primaryPriv)
		cfg.DataDir = filepath.Join(data, "gone")
		if _, err := Stage(context.Background(), cfg); err == nil {
			t.Fatal("Stage succeeded although the floor could not be written")
		}
	})
}

// A restore or rollback puts another data dir in place; the floor staging raised is carried into it, and an older
// dir does not lower it.
func TestStagedFloorSurvivesRestore(t *testing.T) {
	f := newFixture(t, testVersion, false)
	signFloor(f, testVersion, 6, f.primaryPriv)
	cfg, live := floorCfg(f)
	if _, err := Stage(context.Background(), cfg); err != nil {
		t.Fatal(err)
	}
	restored := t.TempDir() // a restored backup holds no floor file
	if n, err := minclient.CopyHighest(live, restored); err != nil || n != 6 {
		t.Fatalf("CopyHighest = %d, %v", n, err)
	}
	mustRead(t, restored, 6)
	older := t.TempDir()
	if n, err := minclient.CopyHighest(older, live); err != nil || n != 6 {
		t.Fatalf("CopyHighest from an older dir = %d, %v", n, err)
	}
	mustRead(t, live, 6)
}
