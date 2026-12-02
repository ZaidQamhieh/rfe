package daemon

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/events"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/authz"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/legacyimport"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

// adminRig is a daemon over a known data directory (so the admin commands can open
// the same database) with the owner registered and one ordinary phone paired.
type adminRig struct {
	d          *Daemon
	dataDir    string
	phoneID    string
	phoneToken string
	admin      *Admin
}

// newAdminRig builds the rig.
func newAdminRig(t *testing.T) *adminRig {
	t.Helper()
	t.Setenv(envSidecars, sidecarOffWords[0])
	dataDir := t.TempDir()
	d, err := New(Options{
		Addr: "127.0.0.1:0", Name: "test-agent", DataDir: dataDir, Roots: []string{t.TempDir()}, RootsExplicit: true,
		Version: "test", TrashDir: filepath.Join(t.TempDir(), "trash"), Restarter: stubRestarter{}, Logf: t.Logf,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(d.Close)
	registerOwner(t, d)

	code, err := d.pairing.Mint(0)
	if err != nil {
		t.Fatal(err)
	}
	rec := do(d, 10, http.MethodPost, api.PathPrefix+"/auth/challenge", "", nil)
	var ch api.ChallengeResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &ch); err != nil || ch.Nonce == "" {
		t.Fatalf("challenge = %d %s", rec.Code, rec.Body)
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	sig := ed25519.Sign(priv, []byte(security.DeviceProofMessageV2(ch.CertFingerprint, ch.Nonce)))
	rec = do(d, 11, http.MethodPost, api.PathPrefix+"/pair", "", map[string]any{
		"pairingCode": code.Code, "deviceLabel": "second phone", "deviceId": "dev-test-2",
		"devicePublicKey": base64.StdEncoding.EncodeToString(pub),
		"nonce":           ch.Nonce, "signature": base64.StdEncoding.EncodeToString(sig),
	})
	var pr api.PairResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &pr); err != nil || pr.DeviceToken == "" {
		t.Fatalf("pair = %d %s", rec.Code, rec.Body)
	}
	a, err := OpenAdmin(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.Close() })
	return &adminRig{d: d, dataDir: dataDir, phoneID: pr.DeviceID, phoneToken: pr.DeviceToken, admin: a}
}

// phoneStatus is what GET /devices answers the phone's token.
func (r *adminRig) phoneStatus() int {
	return do(r.d, 12, http.MethodGet, api.PathPrefix+"/devices", r.phoneToken, nil).Code
}

// row returns the phone's device as the admin list prints it.
func (r *adminRig) row(t *testing.T) (adminDevice, bool) {
	t.Helper()
	var out bytes.Buffer
	if err := r.admin.Devices(&out); err != nil {
		t.Fatal(err)
	}
	var list []adminDevice
	if err := json.Unmarshal(out.Bytes(), &list); err != nil {
		t.Fatalf("devices: %v in %s", err, out.String())
	}
	for _, d := range list {
		if d.ID == r.phoneID {
			return d, true
		}
	}
	return adminDevice{}, false
}

func TestOpenAdminNeedsAnExistingDatabaseAndCreatesNothing(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "absent")
	if _, err := OpenAdmin(dir); !errors.Is(err, ErrNoDatabase) {
		t.Fatalf("OpenAdmin on a missing directory: %v, want ErrNoDatabase", err)
	}
	if _, err := os.Stat(dir); err == nil {
		t.Errorf("OpenAdmin created %s", dir)
	}
	empty := t.TempDir()
	if _, err := OpenAdmin(empty); !errors.Is(err, ErrNoDatabase) {
		t.Fatalf("OpenAdmin on an empty directory: %v, want ErrNoDatabase", err)
	}
	if entries, _ := os.ReadDir(empty); len(entries) != 0 {
		t.Errorf("OpenAdmin wrote %v", entries)
	}
}

func TestAdminRevokeAndRemoveTakeEffectOnTheRunningDaemon(t *testing.T) {
	r := newAdminRig(t)
	if got := r.phoneStatus(); got != http.StatusOK {
		t.Fatalf("before: %d", got)
	}
	if err := r.admin.Revoke(r.phoneID); err != nil {
		t.Fatal(err)
	}
	if got := r.phoneStatus(); got != http.StatusUnauthorized {
		t.Errorf("after revoke the daemon answered %d, want %d (no auth cache)", got, http.StatusUnauthorized)
	}
	if d, ok := r.row(t); !ok || !d.Revoked {
		t.Errorf("row after revoke: %+v found %v", d, ok)
	}
	if err := r.admin.Remove(r.phoneID); err != nil {
		t.Fatal(err)
	}
	if _, ok := r.row(t); ok {
		t.Errorf("still listed after remove")
	}
	if err := r.admin.Remove(r.phoneID); !errors.Is(err, pairing.ErrDeviceNotFound) {
		t.Errorf("remove of a removed device: %v, want ErrDeviceNotFound", err)
	}
}

func TestAdminDeviceIDResolution(t *testing.T) {
	r := newAdminRig(t)
	if err := r.admin.ReadOnly("", true); !errors.Is(err, ErrBadArgument) {
		t.Errorf("empty id: %v, want ErrBadArgument", err)
	}
	if err := r.admin.ReadOnly("no-such-device", true); !errors.Is(err, pairing.ErrDeviceNotFound) {
		t.Errorf("unknown id: %v, want ErrDeviceNotFound", err)
	}
	if err := r.admin.ReadOnly(r.phoneID[:6], true); err != nil {
		t.Errorf("unique prefix: %v", err)
	}
	// An empty-prefix-like arg that matches several devices (the owner's and the phone's) is refused.
	var out bytes.Buffer
	if err := r.admin.Devices(&out); err != nil {
		t.Fatal(err)
	}
	var list []adminDevice
	if err := json.Unmarshal(out.Bytes(), &list); err != nil || len(list) < 2 {
		t.Fatalf("devices: %v %s", err, out.String())
	}
	common := commonPrefix(list[0].ID, list[1].ID)
	if common == "" {
		t.Skip("the two ids share no prefix")
	}
	if err := r.admin.Revoke(common); err == nil || errors.Is(err, pairing.ErrDeviceNotFound) {
		t.Errorf("ambiguous prefix %q: %v, want an ambiguity error", common, err)
	}
}

// commonPrefix is the longest shared start of a and b.
func commonPrefix(a, b string) string {
	n := 0
	for n < len(a) && n < len(b) && a[n] == b[n] {
		n++
	}
	return a[:n]
}

func TestAdminGrantsReadOnlyAndAppsAreStored(t *testing.T) {
	r := newAdminRig(t)
	if err := r.admin.Allow(r.phoneID, "browse,download,wake"); err != nil {
		t.Fatal(err)
	}
	d, _ := r.row(t)
	if !d.CanBrowse || !d.CanDownload || d.CanUpload || d.CanModify || d.CanDelete || d.CanShare {
		t.Errorf("after allow: %+v", d)
	}
	if !d.Browse || !d.Download {
		t.Errorf("the openapi names (browse, download) must match the can... names: %+v", d)
	}
	if err := r.admin.Allow(r.phoneID, "none"); err != nil {
		t.Fatal(err)
	}
	if d, _ = r.row(t); d.CanBrowse || d.CanDownload {
		t.Errorf("after none: %+v", d)
	}
	if err := r.admin.Allow(r.phoneID, "browse,,upload"); !errors.Is(err, ErrBadArgument) {
		t.Errorf("an empty name in the list: %v, want ErrBadArgument", err)
	}
	if err := r.admin.Apps(r.phoneID, true, true); err != nil {
		t.Fatal(err)
	}
	if d, _ = r.row(t); !d.ViewApps || !d.LaunchApps {
		t.Errorf("after apps on on: %+v", d)
	}
	if err := r.admin.Apps(r.phoneID, false, true); err == nil {
		t.Errorf("launch without view was accepted")
	}
	if err := r.admin.ReadOnly(r.phoneID, true); err != nil {
		t.Fatal(err)
	}
	if d, _ = r.row(t); !d.ReadOnly {
		t.Errorf("after readonly: %+v", d)
	}
}

func TestAdminJailNeedsAFolderInsideTheShare(t *testing.T) {
	r := newAdminRig(t)
	if err := r.admin.Jail(r.phoneID, t.TempDir()); err == nil {
		t.Errorf("a folder outside the shared roots was accepted")
	}
	if d, _ := r.row(t); d.JailRoot != "" {
		t.Errorf("a refused jail changed the device: %q", d.JailRoot)
	}
	if err := r.admin.Jail(r.phoneID, ""); err != nil {
		t.Errorf("clearing the jail: %v", err)
	}
}

func TestAdminDecideNamesTheProblemWhenNothingOrManyMatch(t *testing.T) {
	r := newAdminRig(t)
	err := r.admin.Decide("", true)
	if err == nil || !strings.Contains(err.Error(), "0 waiting requests match") || !strings.Contains(err.Error(), cliName+" pair requests") {
		t.Errorf("nothing waiting: %v", err)
	}
	var out bytes.Buffer
	if err := r.admin.PairRequests(&out); err != nil || strings.TrimSpace(out.String()) != "[]" {
		t.Errorf("an empty list must print [], got %q (%v)", out.String(), err)
	}
}

func TestAdminAuditListsTheRevoke(t *testing.T) {
	r := newAdminRig(t)
	if err := r.admin.Revoke(r.phoneID); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := r.admin.Audit(&out, 5); err != nil {
		t.Fatal(err)
	}
	var entries []struct {
		Action, Target string
		At             string
	}
	if err := json.Unmarshal(out.Bytes(), &entries); err != nil || len(entries) == 0 || len(entries) > 5 {
		t.Fatalf("audit: %v in %s", err, out.String())
	}
	found := false
	for _, e := range entries {
		if _, err := time.Parse(time.RFC3339, e.At); err != nil {
			t.Errorf("entry time %q: %v", e.At, err)
		}
		found = found || (strings.Contains(e.Action, "revoke") && e.Target == r.phoneID)
	}
	if !found {
		t.Errorf("no revoke entry for %s in %s", r.phoneID, out.String())
	}
}

// TestAdminChangeReachesTheDevicesWatcher edits through the command-line path and checks the
// daemon's watcher publishes it and drops the revoked device's uploads.
func TestAdminChangeReachesTheDevicesWatcher(t *testing.T) {
	r := newAdminRig(t)
	rig := newDevicesRig(t, r.d.db)
	rig.step() // baseline
	if err := r.admin.Revoke(r.phoneID); err != nil {
		t.Fatal(err)
	}
	rig.step()
	if got := rig.sub.Take(); !slices.Equal(got, []string{events.KindDevices}) {
		t.Errorf("published %v after a command-line revoke", got)
	}
	if got := rig.drops(); !slices.Equal(got, []string{r.phoneID}) {
		t.Errorf("dropped %v, want the revoked phone", got)
	}
}

func TestParseGrants(t *testing.T) {
	tests := []struct {
		list string
		want authz.Grants
		bad  bool
	}{
		{list: "none"},
		{list: "wake"},
		{list: "browse", want: authz.Grants{Browse: true}},
		{list: "share,delete,modify,upload,download,browse", want: authz.Grants{Browse: true, Download: true, Upload: true, Modify: true, Delete: true, Share: true}},
		{list: "", bad: true},
		{list: "browse,", bad: true},
		{list: "Browse", bad: true},
		{list: "none,browse", bad: true},
	}
	for _, tc := range tests {
		got, err := parseGrants(tc.list)
		if tc.bad != errors.Is(err, ErrBadArgument) || (!tc.bad && (err != nil || got != tc.want)) {
			t.Errorf("parseGrants(%q) = %+v, %v; want %+v bad=%v", tc.list, got, err, tc.want, tc.bad)
		}
	}
}

func TestRunPairJSONHonoursTheLifetimeAndAddress(t *testing.T) {
	dir := t.TempDir()
	var out bytes.Buffer
	const wantAddr = "127.0.0.1:4321"
	if err := RunPair(dir, PairOptions{Addr: wantAddr, TTL: 2 * time.Minute, JSON: true}, &out); err != nil {
		t.Fatal(err)
	}
	var got pairJSON
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("%v in %s", err, out.String())
	}
	if got.PairingCode == "" || got.PairingCode != got.QRPayload.PairingCode || got.ExpiresInSeconds != 120 || got.QRPayload.Address != wantAddr {
		t.Errorf("pair JSON %+v", got)
	}
	if err := RunPair(t.TempDir(), PairOptions{TTL: -time.Second}, &out); !errors.Is(err, ErrBadArgument) {
		t.Errorf("a negative lifetime: %v, want ErrBadArgument", err)
	}
}

func TestRunInfoNamesTheLiveDatabase(t *testing.T) {
	dir := t.TempDir()
	var out bytes.Buffer
	if err := RunInfo(dir, "9.9.9", true, &out); err != nil {
		t.Fatal(err)
	}
	var got infoJSON
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got != (infoJSON{DataDir: dir, Database: filepath.Join(dir, legacyimport.NewDBName), Version: "9.9.9"}) {
		t.Errorf("info = %+v", got)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Errorf("info wrote %v", entries)
	}
}
