package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	osuser "os/user"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/localclient"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/legacyimport"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

// Words the admin tests rely on.
const (
	ttlWord          = "90s"
	ttlSeconds       = 90
	otherListenAddr  = "127.0.0.1:9"
	phoneLabel       = "admin test phone"
	waitingRequests  = "waiting requests match"
	revokeAction     = "revoke"
	subFolder        = "jailed"
	nonceBytesLength = 16
)

// adminDeviceRow is the part of a device that the admin tests read.
type adminDeviceRow struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Revoked     bool   `json:"revoked"`
	JailRoot    string `json:"jailRoot"`
	ReadOnly    bool   `json:"readOnly"`
	ViewApps    bool   `json:"viewApps"`
	LaunchApps  bool   `json:"launchApps"`
	CanBrowse   bool   `json:"canBrowse"`
	CanDownload bool   `json:"canDownload"`
	CanUpload   bool   `json:"canUpload"`
	CanModify   bool   `json:"canModify"`
	CanDelete   bool   `json:"canDelete"`
	CanShare    bool   `json:"canShare"`
}

// rig is an imported old data directory with a running daemon, and the two
// devices the tests act on: an ordinary phone and the owner's login device.
type rig struct {
	dir         string
	fingerprint string
	s           *served
	phone       adminDeviceRow // a paired, not revoked, not login device
	phoneToken  string
	ownerToken  string // a login device: sees everything
}

// newRig imports the old fixture, starts the daemon on it and finds the two devices.
func newRig(t *testing.T) *rig {
	t.Helper()
	f, fp := oldAgentDir(t)
	importOld(t, f.DataDir)
	r := &rig{dir: f.DataDir, fingerprint: fp, s: serve(t, f.DataDir, fp)}
	for _, d := range f.Expected.Devices {
		if !d.Authenticates || d.Revoked {
			continue
		}
		switch {
		case d.ViaLogin && r.ownerToken == "":
			r.ownerToken = f.Tokens[d.ID]
		case !d.ViaLogin && r.phoneToken == "":
			r.phone = adminDeviceRow{ID: d.ID}
			r.phoneToken = f.Tokens[d.ID]
		}
	}
	if r.ownerToken == "" || r.phoneToken == "" {
		t.Fatalf("the fixture has no usable owner and phone devices (owner %q, phone %q)", r.ownerToken, r.phoneToken)
	}
	return r
}

// admin runs an admin command on the rig's data directory.
func (r *rig) admin(args ...string) (code int, stdout, stderr string) {
	return cli(append(args, "-"+flagData, r.dir)...)
}

// mustAdmin runs an admin command that must succeed.
func (r *rig) mustAdmin(t *testing.T, args ...string) string {
	t.Helper()
	code, out, errOut := r.admin(args...)
	if code != exitOK {
		t.Fatalf("%v: exit %d, stderr %q, stdout %q", args, code, errOut, out)
	}
	return out
}

// deviceRows lists the devices through the command line.
func (r *rig) deviceRows(t *testing.T) []adminDeviceRow {
	t.Helper()
	var rows []adminDeviceRow
	out := r.mustAdmin(t, cmdDevices, "-"+flagJSON)
	if err := json.Unmarshal([]byte(out), &rows); err != nil {
		t.Fatalf("devices -json printed %q: %v", out, err)
	}
	return rows
}

// phoneRow is the current row of the rig's phone, or false once it is gone.
func (r *rig) phoneRow(t *testing.T) (adminDeviceRow, bool) {
	t.Helper()
	for _, d := range r.deviceRows(t) {
		if d.ID == r.phone.ID {
			return d, true
		}
	}
	return adminDeviceRow{}, false
}

// phoneStatus is what GET /devices answers the phone's own token right now.
func (r *rig) phoneStatus() int {
	status, _ := r.s.devices(r.phoneToken)
	return status
}

// startRequest makes a new phone ask to be paired and reveal its nonce, as the app does;
// it returns the request id and the secret nonce the phone polls with.
func startRequest(t *testing.T, s *served, fingerprint, deviceID string) (reqID, clientNonce string) {
	t.Helper()
	status, raw := s.call(http.MethodPost, "/auth/challenge", "", nil)
	var ch api.ChallengeResponse
	if err := json.Unmarshal(raw, &ch); status != http.StatusOK || err != nil {
		t.Fatalf("challenge = %d %s (%v)", status, raw, err)
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	nonce := make([]byte, nonceBytesLength)
	if _, err := rand.Read(nonce); err != nil {
		t.Fatal(err)
	}
	commit := sha256.Sum256(nonce)
	sig := ed25519.Sign(priv, []byte(security.DeviceProofMessageV2(fingerprint, ch.Nonce)))
	status, raw = s.call(http.MethodPost, "/pair/request", "", map[string]any{
		"deviceLabel": phoneLabel, "deviceId": deviceID,
		"devicePublicKey": base64.StdEncoding.EncodeToString(pub),
		"nonce":           ch.Nonce, "signature": base64.StdEncoding.EncodeToString(sig),
		"clientNonceCommit": hex.EncodeToString(commit[:]),
	})
	var created struct {
		RequestID string `json:"requestId"`
	}
	if err := json.Unmarshal(raw, &created); status != http.StatusOK || err != nil || created.RequestID == "" {
		t.Fatalf("pair request = %d %s (%v)", status, raw, err)
	}
	clientNonce = hex.EncodeToString(nonce)
	if status, raw = s.call(http.MethodPost, "/pair/request/"+created.RequestID+"/reveal", "", map[string]string{"clientNonce": clientNonce}); status != http.StatusOK {
		t.Fatalf("reveal = %d %s", status, raw)
	}
	return created.RequestID, clientNonce
}

// pollRequest asks for the owner's answer: the status and, once approved, the token.
func pollRequest(t *testing.T, s *served, reqID, clientNonce string) (status, token string) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, "https://"+s.addr+api.PathPrefix+"/pair/request/"+reqID, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set(pairing.PollNonceHeader, clientNonce)
	resp, err := s.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var body struct {
		Status      string `json:"status"`
		DeviceToken string `json:"deviceToken"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatalf("poll: status %d: %v", resp.StatusCode, err)
	}
	return body.Status, body.DeviceToken
}

// pairWithCode pairs a new phone with a one-time code and returns its bearer token.
func pairWithCode(t *testing.T, s *served, fingerprint, code, deviceID string) string {
	t.Helper()
	status, raw := s.call(http.MethodPost, "/auth/challenge", "", nil)
	var ch api.ChallengeResponse
	if err := json.Unmarshal(raw, &ch); status != http.StatusOK || err != nil {
		t.Fatalf("challenge = %d %s (%v)", status, raw, err)
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	sig := ed25519.Sign(priv, []byte(security.DeviceProofMessageV2(fingerprint, ch.Nonce)))
	status, raw = s.call(http.MethodPost, "/pair", "", map[string]any{
		"pairingCode": code, "deviceLabel": phoneLabel, "deviceId": deviceID,
		"devicePublicKey": base64.StdEncoding.EncodeToString(pub),
		"nonce":           ch.Nonce, "signature": base64.StdEncoding.EncodeToString(sig),
	})
	var pr api.PairResponse
	if err := json.Unmarshal(raw, &pr); status != http.StatusOK || err != nil || pr.DeviceToken == "" {
		t.Fatalf("pair = %d %s (%v)", status, raw, err)
	}
	return pr.DeviceToken
}

// TestPairJSONPrintsTheCodeAndThePairingWorks mints a code with `pair -json -ttl`
// and pairs a phone with it over HTTPS.
func TestPairJSONPrintsTheCodeAndThePairingWorks(t *testing.T) {
	f, fp := oldAgentDir(t)
	importOld(t, f.DataDir)

	code, out, errOut := cli(cmdPair, "-"+flagJSON, "--"+flagOffline, "-"+flagTTL, ttlWord, "-"+flagData, f.DataDir)
	if code != exitOK {
		t.Fatalf("pair -json: exit %d, stderr %q", code, errOut)
	}
	var got struct {
		PairingCode      string          `json:"pairingCode"`
		ExpiresInSeconds int64           `json:"expiresInSeconds"`
		QRPayload        json.RawMessage `json:"qrPayload"`
	}
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("pair -json printed %q: %v", out, err)
	}
	if got.PairingCode == "" || got.ExpiresInSeconds != ttlSeconds {
		t.Errorf("code %q expires in %d s, want a code and %d s", got.PairingCode, got.ExpiresInSeconds, ttlSeconds)
	}
	var qr map[string]any
	if err := json.Unmarshal(got.QRPayload, &qr); err != nil {
		t.Fatalf("qrPayload %s: %v", got.QRPayload, err)
	}
	if qr["certFingerprint"] != fp || qr["pairingCode"] != got.PairingCode {
		t.Errorf("qrPayload %s: want the agent's fingerprint %s and the same code", got.QRPayload, fp)
	}
	if _, has := qr["address"]; !has {
		t.Errorf("qrPayload %s has no address", got.QRPayload)
	}
	if _, has := qr["username"]; has {
		t.Errorf("a device code carries no username: %s", got.QRPayload)
	}

	s := serve(t, f.DataDir, fp)
	token := pairWithCode(t, s, fp, got.PairingCode, pairedDeviceID)
	if status, ids := s.devices(token); status != http.StatusOK || len(ids) != 1 {
		t.Errorf("the new token: GET /devices = %d %v, want 200 and only the new device", status, ids)
	}
}

// TestPairJSONOnAFreshDirIsAnOwnerCodeWithTheUsername checks the owner case and the -addr flag.
func TestPairJSONOnAFreshDirIsAnOwnerCodeWithTheUsername(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "fresh")
	code, out, errOut := cli(cmdPair, "-"+flagJSON, "--"+flagOffline, "-"+flagAddr, otherListenAddr, "-"+flagData, dir)
	if code != exitOK {
		t.Fatalf("pair -json: exit %d, stderr %q", code, errOut)
	}
	var got struct {
		QRPayload struct {
			Address  string `json:"address"`
			Username string `json:"username"`
		} `json:"qrPayload"`
	}
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("pair -json printed %q: %v", out, err)
	}
	if got.QRPayload.Address != otherListenAddr {
		t.Errorf("address %q, want the -addr value %q", got.QRPayload.Address, otherListenAddr)
	}
	u, err := osuser.Current()
	if err != nil {
		t.Skipf("no current user to compare with: %v", err)
	}
	if got.QRPayload.Username != u.Username {
		t.Errorf("owner code username %q, want the signed-in user %q", got.QRPayload.Username, u.Username)
	}
}

// TestPairRefusesANegativeLifetimeBeforeWritingAnything checks the exit status 2 path.
func TestPairRefusesANegativeLifetimeBeforeWritingAnything(t *testing.T) {
	dir := t.TempDir()
	if code, _, _ := cli(cmdPair, "-"+flagTTL, "-5s", "-"+flagData, dir); code != exitUsage {
		t.Errorf("exit %d, want %d", code, exitUsage)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Errorf("a refused pair wrote %v", entries)
	}
}

// TestDevicesJSONListsEveryDeviceWithTheDesktopFieldNames reads the device list while the daemon runs.
func TestDevicesJSONListsEveryDeviceWithTheDesktopFieldNames(t *testing.T) {
	r := newRig(t)
	out := r.mustAdmin(t, cmdDevices, "-"+flagJSON)
	var raw []map[string]any
	if err := json.Unmarshal([]byte(out), &raw); err != nil {
		t.Fatalf("devices -json printed %q: %v", out, err)
	}
	if len(raw) < 2 {
		t.Fatalf("want the imported devices, got %s", out)
	}
	for _, key := range []string{
		"id", "label", "created", "lastSeen", "revoked", "lastAddress", "jailRoot", "readOnly", "viewApps", "launchApps",
		"canBrowse", "canDownload", "canUpload", "canModify", "canDelete", "canShare",
	} {
		for _, d := range raw {
			if _, ok := d[key]; !ok {
				t.Errorf("device %v lacks the field %q the desktop reads", d["id"], key)
			}
		}
	}
	// The same ids the HTTP API shows the owner.
	status, ids := r.s.devices(r.ownerToken)
	var cliIDs []string
	for _, d := range raw {
		cliIDs = append(cliIDs, d["id"].(string))
	}
	if status != http.StatusOK || !sameSet(ids, cliIDs) {
		t.Errorf("GET /devices = %d %v, the command line lists %v", status, ids, cliIDs)
	}
}

// TestRevokeStopsTheTokenOfARunningDaemon: a revoke from the command line is
// seen by the daemon on the phone's very next request (it caches no auth state).
func TestRevokeStopsTheTokenOfARunningDaemon(t *testing.T) {
	r := newRig(t)
	if got := r.phoneStatus(); got != http.StatusOK {
		t.Fatalf("before: the phone's token answered %d", got)
	}
	r.mustAdmin(t, cmdRevoke, r.phone.ID)
	if got := r.phoneStatus(); got != http.StatusUnauthorized {
		t.Errorf("after revoke the token answered %d, want %d", got, http.StatusUnauthorized)
	}
	if d, ok := r.phoneRow(t); !ok || !d.Revoked {
		t.Errorf("the device row after revoke: %+v (found %v), want revoked", d, ok)
	}
	// A revoked device cannot be changed, as over HTTP.
	if code, _, errOut := r.admin(cmdReadOnly, r.phone.ID, wordOn); code != exitFail || !strings.Contains(errOut, pairing.ErrDeviceRevoked.Error()) {
		t.Errorf("readonly on a revoked device: exit %d, stderr %q", code, errOut)
	}
}

// TestRemoveDeletesTheDeviceAndAcceptsAnIDPrefix removes by a unique id prefix.
func TestRemoveDeletesTheDeviceAndAcceptsAnIDPrefix(t *testing.T) {
	r := newRig(t)
	prefix := r.phone.ID[:len(r.phone.ID)-1]
	count := 0
	for _, d := range r.deviceRows(t) {
		if strings.HasPrefix(d.ID, prefix) {
			count++
		}
	}
	if count != 1 {
		t.Skipf("the id prefix %q is not unique in the fixture", prefix)
	}
	r.mustAdmin(t, cmdRemove, prefix)
	if _, ok := r.phoneRow(t); ok {
		t.Errorf("the device is still listed after remove")
	}
	if got := r.phoneStatus(); got != http.StatusUnauthorized {
		t.Errorf("after remove the token answered %d, want %d", got, http.StatusUnauthorized)
	}
	code, _, errOut := r.admin(cmdRemove, r.phone.ID)
	if code != exitFail || !strings.Contains(errOut, pairing.ErrDeviceNotFound.Error()) {
		t.Errorf("remove of a missing device: exit %d, stderr %q", code, errOut)
	}
}

// TestAllowReadOnlyAndAppsChangeTheDevice reads every change back through `devices -json`.
func TestAllowReadOnlyAndAppsChangeTheDevice(t *testing.T) {
	r := newRig(t)

	r.mustAdmin(t, cmdAllow, r.phone.ID, "browse,upload,wake")
	d, _ := r.phoneRow(t)
	if !d.CanBrowse || !d.CanUpload || d.CanDownload || d.CanModify || d.CanDelete || d.CanShare {
		t.Errorf("after allow browse,upload: %+v", d)
	}
	r.mustAdmin(t, cmdAllow, r.phone.ID, "none")
	if d, _ = r.phoneRow(t); d.CanBrowse || d.CanUpload || d.CanDownload || d.CanModify || d.CanDelete || d.CanShare {
		t.Errorf("after allow none: %+v", d)
	}
	if code, _, errOut := r.admin(cmdAllow, r.phone.ID, "browse,fly"); code != exitUsage || !strings.Contains(errOut, "fly") {
		t.Errorf("allow with an unknown name: exit %d, stderr %q, want %d", code, errOut, exitUsage)
	}

	r.mustAdmin(t, cmdReadOnly, r.phone.ID, wordOn)
	if d, _ = r.phoneRow(t); !d.ReadOnly {
		t.Errorf("after readonly on: %+v", d)
	}
	r.mustAdmin(t, cmdReadOnly, r.phone.ID, wordOff)
	if d, _ = r.phoneRow(t); d.ReadOnly {
		t.Errorf("after readonly off: %+v", d)
	}
	if code, _, _ := r.admin(cmdReadOnly, r.phone.ID, "maybe"); code != exitUsage {
		t.Errorf("readonly maybe: exit %d, want %d", code, exitUsage)
	}

	r.mustAdmin(t, cmdApps, r.phone.ID, wordOn, wordOn)
	if d, _ = r.phoneRow(t); !d.ViewApps || !d.LaunchApps {
		t.Errorf("after apps on on: %+v", d)
	}
	r.mustAdmin(t, cmdApps, r.phone.ID, wordOn, wordOff)
	if d, _ = r.phoneRow(t); !d.ViewApps || d.LaunchApps {
		t.Errorf("after apps on off: %+v", d)
	}
	if code, _, errOut := r.admin(cmdApps, r.phone.ID, wordOff, wordOn); code != exitFail || errOut == "" {
		t.Errorf("apps off on (launch without view): exit %d, stderr %q, want a refusal", code, errOut)
	}
}

// TestJailConfinesAndClearsAndRefusesAFolderOutsideTheShare uses the folder the daemon shares.
func TestJailConfinesAndClearsAndRefusesAFolderOutsideTheShare(t *testing.T) {
	r := newRig(t)
	status, raw := r.s.call(http.MethodGet, "/settings", r.ownerToken, nil)
	var set struct {
		Roots []string `json:"roots"`
	}
	if err := json.Unmarshal(raw, &set); status != http.StatusOK || err != nil || len(set.Roots) == 0 {
		t.Fatalf("GET /settings = %d %s (%v)", status, raw, err)
	}
	sub := filepath.Join(set.Roots[0], subFolder)
	if err := os.Mkdir(sub, 0o755); err != nil {
		t.Fatal(err)
	}

	r.mustAdmin(t, cmdJail, r.phone.ID, sub)
	d, _ := r.phoneRow(t)
	if resolved, err := filepath.EvalSymlinks(sub); err != nil || (d.JailRoot != sub && d.JailRoot != resolved) {
		t.Errorf("jailRoot %q, want %q", d.JailRoot, sub)
	}
	r.mustAdmin(t, cmdJail, r.phone.ID, "")
	if d, _ = r.phoneRow(t); d.JailRoot != "" {
		t.Errorf("jailRoot %q after clearing, want empty", d.JailRoot)
	}
	if code, _, errOut := r.admin(cmdJail, r.phone.ID, t.TempDir()); code != exitFail || errOut == "" {
		t.Errorf("jail outside the shared folders: exit %d, stderr %q, want a refusal", code, errOut)
	}
	if d, _ = r.phoneRow(t); d.JailRoot != "" {
		t.Errorf("a refused jail changed the device: %q", d.JailRoot)
	}
}

// TestPairRequestsAcceptAndRejectOverTheCommandLine runs the approve-on-the-PC flow from the command line.
// openPairingDialog opens the owner's pairing dialog through the local socket. A pair request is taken only while it is open (S1).
func openPairingDialog(t *testing.T, r *rig) {
	t.Helper()
	lc := localclient.New(r.dir)
	defer lc.Close()
	if err := lc.Do(context.Background(), http.MethodPost, api.PathPrefix+"/pairing/generate", nil, nil); err != nil {
		t.Fatalf("open the pairing dialog: %v", err)
	}
}

func TestPairRequestsAcceptAndRejectOverTheCommandLine(t *testing.T) {
	r := newRig(t)
	var none []map[string]any
	if err := json.Unmarshal([]byte(r.mustAdmin(t, cmdPair, pairRequests, "-"+flagJSON)), &none); err != nil || len(none) != 0 {
		t.Fatalf("no request waits, pair requests printed %v (%v)", none, err)
	}
	if code, _, errOut := r.admin(cmdPair, pairAccept, "nope"); code != exitFail || !strings.Contains(errOut, waitingRequests) {
		t.Errorf("accept with nothing waiting: exit %d, stderr %q", code, errOut)
	}

	openPairingDialog(t, r)
	reqID, nonce := startRequest(t, r.s, r.fingerprint, pairedDeviceID)
	var waiting []struct {
		ID        string `json:"id"`
		Label     string `json:"label"`
		MatchCode string `json:"matchCode"`
		RemoteIP  string `json:"remoteIp"`
		Replaces  string `json:"replaces"`
		ExpiresAt string `json:"expiresAt"`
	}
	if err := json.Unmarshal([]byte(r.mustAdmin(t, cmdPair, pairRequests, "-"+flagJSON)), &waiting); err != nil || len(waiting) != 1 {
		t.Fatalf("pair requests printed %v (%v), want the one request", waiting, err)
	}
	w := waiting[0]
	if _, err := time.Parse(time.RFC3339, w.ExpiresAt); w.ID != reqID || w.Label != phoneLabel || w.MatchCode == "" || w.RemoteIP == "" || err != nil {
		t.Errorf("waiting request %+v (expiresAt parse: %v)", w, err)
	}
	if status, _ := pollRequest(t, r.s, reqID, nonce); status != pairing.StatusPending {
		t.Errorf("before the owner answers the phone sees %q, want %q", status, pairing.StatusPending)
	}

	r.mustAdmin(t, cmdPair, pairAccept, reqID[:8])
	status, token := pollRequest(t, r.s, reqID, nonce)
	if status != pairing.StatusApproved || token == "" {
		t.Fatalf("after accept the phone sees %q with token %q", status, token)
	}
	if st, _ := r.s.devices(token); st != http.StatusOK {
		t.Errorf("the approved phone's token answered %d", st)
	}

	// A second request is rejected by its full id and never gets a token.
	reqID2, nonce2 := startRequest(t, r.s, r.fingerprint, pairedDeviceID+"-two")
	r.mustAdmin(t, cmdPair, pairReject, reqID2)
	if status, token = pollRequest(t, r.s, reqID2, nonce2); status != pairing.StatusRejected || token != "" {
		t.Errorf("after reject the phone sees %q with token %q", status, token)
	}
}

// TestPairAcceptWithSeveralWaitingNeedsAnID names the request to answer when two wait.
func TestPairAcceptWithSeveralWaitingNeedsAnID(t *testing.T) {
	r := newRig(t)
	openPairingDialog(t, r)
	startRequest(t, r.s, r.fingerprint, pairedDeviceID+"-a")
	second := *r.s // a second source: one live request is kept per source
	second.client = fromLoopback(r.s.client, "127.0.0.2")
	startRequest(t, &second, r.fingerprint, pairedDeviceID+"-b")
	code, _, errOut := r.admin(cmdPair, pairAccept)
	if code != exitFail || !strings.Contains(errOut, "2 "+waitingRequests) {
		t.Errorf("accept without an id: exit %d, stderr %q", code, errOut)
	}
}

// TestAuditJSONListsTheNewestEntries checks the page size and that a revoke is recorded.
func TestAuditJSONListsTheNewestEntries(t *testing.T) {
	r := newRig(t)
	r.mustAdmin(t, cmdRevoke, r.phone.ID)
	var entries []struct {
		ID     any    `json:"id"`
		At     string `json:"at"`
		Action string `json:"action"`
		Actor  string `json:"actor"`
		Target string `json:"target"`
		Detail string `json:"detail"`
	}
	out := r.mustAdmin(t, cmdAudit, "-"+flagJSON, "-"+flagCount, "3")
	if err := json.Unmarshal([]byte(out), &entries); err != nil {
		t.Fatalf("audit -json printed %q: %v", out, err)
	}
	if len(entries) == 0 || len(entries) > 3 {
		t.Fatalf("audit -n 3 printed %d entries: %s", len(entries), out)
	}
	found := false
	for _, e := range entries {
		if _, err := time.Parse(time.RFC3339, e.At); err != nil || e.Action == "" {
			t.Errorf("entry %+v: want an RFC 3339 time and an action", e)
		}
		found = found || (strings.Contains(e.Action, revokeAction) && e.Target == r.phone.ID)
	}
	if !found {
		t.Errorf("the revoke of %s is not among the newest entries: %s", r.phone.ID, out)
	}
}

// TestInfoJSONNamesTheDatabaseAndWritesNothing checks the info command on a directory that does not exist.
func TestInfoJSONNamesTheDatabaseAndWritesNothing(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "absent")
	code, out, errOut := cli(cmdInfo, "-"+flagJSON, "-"+flagData, dir)
	if code != exitOK {
		t.Fatalf("info: exit %d, stderr %q", code, errOut)
	}
	var got map[string]string
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("info -json printed %q: %v", out, err)
	}
	want := map[string]string{"dataDir": dir, "database": filepath.Join(dir, legacyimport.NewDBName), "version": version}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("info = %v, want %v", got, want)
	}
	if _, err := os.Stat(dir); err == nil {
		t.Errorf("info created %s", dir)
	}
}

// TestAdminCommandsNeverCreateADatabase: a mistyped data directory is an error, not a new agent.
func TestAdminCommandsNeverCreateADatabase(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "absent")
	for _, args := range [][]string{
		{cmdDevices, "-" + flagJSON},
		{cmdPair, pairRequests, "-" + flagJSON},
		{cmdAudit, "-" + flagJSON},
		{cmdRevoke, "some-id"},
	} {
		code, out, errOut := cli(append(args, "--"+flagOffline, "-"+flagData, dir)...)
		if code != exitFail || out != "" || !strings.Contains(errOut, "no agent database") {
			t.Errorf("%v: exit %d, stdout %q, stderr %q", args, code, out, errOut)
		}
	}
	if _, err := os.Stat(dir); err == nil {
		t.Errorf("an admin command created %s", dir)
	}
}

// TestAdminCommandsRejectBadUsage covers the exit status 2 paths of the admin commands.
func TestAdminCommandsRejectBadUsage(t *testing.T) {
	dir := t.TempDir()
	for _, args := range [][]string{
		{cmdRevoke},
		{cmdRevoke, "a", "b"},
		{cmdAllow, "a"},
		{cmdApps, "a", wordOn},
		{cmdJail, "a"},
		{cmdDevices, "stray"},
		{cmdAudit, "-" + flagCount, "many"},
		{cmdInfo, "stray"},
		{cmdPair, pairRequests, "stray"},
		{cmdPair, "-" + flagTTL, "soon"},
	} {
		if code, _, _ := cli(append(args, "-"+flagData, dir)...); code != exitUsage {
			t.Errorf("%v: exit %d, want %d", args, code, exitUsage)
		}
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Errorf("a usage error wrote %v", entries)
	}
}
