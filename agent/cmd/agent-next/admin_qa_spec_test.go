// Spec QA tests for the agent-next admin CLI (requirements R1 to R6 of the brief).
//
// Target: agent/cmd/agent-next (run, the dispatcher in main.go). The daemon's HTTP
// API on 127.0.0.1 is used only to redeem pairing codes and to drive approve-on-PC
// requests, the way a phone does.
// Requirements covered: R1 (pair -json), R2 (devices -json, revoke, remove, unknown id),
// R3 (allow, readonly, apps, jail, refusals), R4 (pair requests, pair accept|reject),
// R5 (audit -json -n), R6 (info -json, unknown subcommand).
// Run: from the agent module directory: go test ./cmd/agent-next -run TestQAReq -count=1 -v
//
// Expected values come from the requirement text in the brief. The code is reached
// only through run(), the daemon's public API and the RFE_DATA_DIR variable.
package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/localclient"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/daemon"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

const (
	qaEnvSidecars = "RFE_SIDECARS" // read by the daemon; "off" keeps helper programs from starting
	qaSidecarsOff = "off"
	qaLoopback    = "127.0.0.1:0"
	qaTimeout     = 10 * time.Second
	qaShutdown    = 5 * time.Second
	qaDBName      = "agent-v3.db" // R2 and R6: the database the devices belong to
	qaPassword    = "qa-fake-passphrase-0123"
	qaOwnerID     = "qa-owner-device"
	qaOwnerLabel  = "qa owner phone"
	qaPhoneID     = "qa-phone-device"
	qaPhoneLabel  = "qa phone"
	qaNonceBytes  = 16 // size of the phone's nonce in the approve-on-PC flow
	qaAllWords    = "browse,download,upload,modify,delete,share"
	qaExitOK      = 0
	qaExitError   = 1 // R2: an unknown id is an error on stderr, exit 1
	qaExitUsage   = 2 // R6: an unknown subcommand exits 2
)

// qaGrantWord maps the words allow takes to the devices -json keys they set (the
// names desktop/ui/v5-localpc.js reads). The UI's "wake" word is left out: devices
// -json shows no field for it, so R3 gives it no expectation here.
var qaGrantWord = map[string]string{
	"browse": "canBrowse", "download": "canDownload", "upload": "canUpload",
	"modify": "canModify", "delete": "canDelete", "share": "canShare",
}

var qaGrantKeys = []string{"canBrowse", "canDownload", "canUpload", "canModify", "canDelete", "canShare"}

// qaGrantAliases are the openapi names of the same grants; the CLI prints both spellings.
var qaGrantAliases = []string{"browse", "download", "upload", "modify", "delete", "share"}

// qaServer is the daemon serving one data directory on loopback, reached through a
// client that pins the daemon's certificate.
type qaServer struct {
	t      *testing.T
	addr   string
	client *http.Client
}

// qaPhone is a device candidate: its id, its label and its own signing key.
type qaPhone struct {
	id, label string
	pub       ed25519.PublicKey
	priv      ed25519.PrivateKey
}

// qaDataDir points the daemon and the admin CLI at a fresh data directory
// (daemon.DefaultDataDir reads RFE_DATA_DIR) and at a fresh HOME, so nothing under
// the real home is read or written.
func qaDataDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv(daemon.EnvDataDir, dir)
	t.Setenv("HOME", t.TempDir())
	t.Setenv(qaEnvSidecars, qaSidecarsOff)
	return dir
}

// qaRun runs one admin command in-process through the dispatcher.
func qaRun(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var out, errOut bytes.Buffer
	code := run(args, &out, &errOut)
	return code, out.String(), errOut.String()
}

// qaMustRun runs a command that must succeed and returns its stdout.
func qaMustRun(t *testing.T, args ...string) string {
	t.Helper()
	code, out, errOut := qaRun(t, args...)
	if code != qaExitOK {
		t.Fatalf("%v: exit %d, stderr %q", args, code, errOut)
	}
	return out
}

// qaObject parses stdout as exactly one JSON object.
func qaObject(t *testing.T, raw string) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		t.Fatalf("want one JSON object, got %q: %v", raw, err)
	}
	return m
}

// qaArray parses stdout as a JSON array of objects.
func qaArray(t *testing.T, raw string) []map[string]any {
	t.Helper()
	var list []map[string]any
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		t.Fatalf("want a JSON array of objects, got %q: %v", raw, err)
	}
	return list
}

func qaStr(t *testing.T, m map[string]any, key string) string {
	t.Helper()
	s, ok := m[key].(string)
	if !ok {
		t.Fatalf("%q is %v (%T), want a string", key, m[key], m[key])
	}
	return s
}

func qaMap(t *testing.T, m map[string]any, key string) map[string]any {
	t.Helper()
	obj, ok := m[key].(map[string]any)
	if !ok {
		t.Fatalf("%q is %v (%T), want an object", key, m[key], m[key])
	}
	return obj
}

func qaNum(t *testing.T, m map[string]any, key string) float64 {
	t.Helper()
	n, ok := m[key].(float64)
	if !ok {
		t.Fatalf("%q is %v (%T), want a number", key, m[key], m[key])
	}
	return n
}

// qaFlag reads a boolean field. An absent field is read as off, as the desktop UI
// reads it (!!d.canBrowse); a field of another type fails the test.
func qaFlag(t *testing.T, row map[string]any, key string) bool {
	t.Helper()
	v, ok := row[key]
	if !ok {
		return false
	}
	b, isBool := v.(bool)
	if !isBool {
		t.Fatalf("%s is %v (%T), want a boolean", key, v, v)
	}
	return b
}

// qaText reads a text field; an absent field reads as "", as the desktop UI reads
// jailRoot (d.jailRoot || ”).
func qaText(t *testing.T, row map[string]any, key string) string {
	t.Helper()
	v, ok := row[key]
	if !ok {
		return ""
	}
	s, isString := v.(string)
	if !isString {
		t.Fatalf("%s is %v (%T), want a string", key, v, v)
	}
	return s
}

func qaDevices(t *testing.T) []map[string]any {
	t.Helper()
	return qaArray(t, qaMustRun(t, "devices", "-json"))
}

func qaRow(list []map[string]any, id string) map[string]any {
	for _, r := range list {
		if r["id"] == id {
			return r
		}
	}
	return nil
}

// qaSnapshot returns the devices -json row for id and fails when there is none.
func qaSnapshot(t *testing.T, id string) map[string]any {
	t.Helper()
	row := qaRow(qaDevices(t), id)
	if row == nil {
		t.Fatalf("devices -json has no row for %s", id)
	}
	return row
}

// qaWithout returns a copy of m without the given keys.
func qaWithout(m map[string]any, keys ...string) map[string]any {
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = v
	}
	for _, k := range keys {
		delete(out, k)
	}
	return out
}

// qaOnlyChanged fails unless the row differs between before and after only in keys.
func qaOnlyChanged(t *testing.T, before, after map[string]any, keys ...string) {
	t.Helper()
	if !reflect.DeepEqual(qaWithout(before, keys...), qaWithout(after, keys...)) {
		t.Errorf("fields other than %v changed:\nbefore %v\nafter  %v", keys, before, after)
	}
}

// qaWantGrants is the grant state after allow is given words.
func qaWantGrants(words ...string) map[string]bool {
	want := make(map[string]bool, len(qaGrantKeys))
	for _, k := range qaGrantKeys {
		want[k] = false
	}
	for _, w := range words {
		want[qaGrantWord[w]] = true
	}
	return want
}

// qaCheckCodeShape checks the pair -json object: the code, its TTL, and the QR payload
// the phone scans.
func qaCheckCodeShape(t *testing.T, m map[string]any) {
	t.Helper()
	if qaStr(t, m, "pairingCode") == "" {
		t.Errorf("pairingCode is empty")
	}
	qaNum(t, m, "expiresInSeconds")
	qr := qaMap(t, m, "qrPayload")
	for _, k := range []string{"address", "certFingerprint", "pairingCode"} {
		if _, ok := qr[k]; !ok {
			t.Errorf("qrPayload has no %q: %v", k, qr)
		}
	}
	if qr["pairingCode"] != m["pairingCode"] {
		t.Errorf("qrPayload.pairingCode %v differs from pairingCode %v", qr["pairingCode"], m["pairingCode"])
	}
}

func newQAPhone(t *testing.T, id, label string) qaPhone {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return qaPhone{id: id, label: label, pub: pub, priv: priv}
}

// qaShared is the folder the most recent qaStart shared.
var qaShared string

func qaSharedRoot(t *testing.T) string {
	t.Helper()
	qaShared = t.TempDir()
	return qaShared
}

// qaStart serves the daemon on dir over loopback until the test ends.
func qaStart(t *testing.T, dir string) *qaServer {
	t.Helper()
	d, err := daemon.New(daemon.Options{
		Addr: qaLoopback, Name: "qa-spec", DataDir: dir, Version: "test",
		Roots: []string{qaSharedRoot(t)}, RootsExplicit: true,
		TrashDir: filepath.Join(t.TempDir(), "trash"), Logf: t.Logf,
	})
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	if _, err := d.StartLocal(); err != nil { // the admin commands reach the daemon through its local socket
		d.Close()
		t.Fatalf("StartLocal: %v", err)
	}
	// A fresh install refuses HTTPS /register until the owner switches an account option on (FR-13); the
	// owner does that through the local socket, so these tests can redeem codes the way a phone does.
	lc := localclient.New(dir)
	err = lc.Do(context.Background(), http.MethodPatch, api.PathPrefix+"/settings", map[string]any{"addCentral": true}, nil)
	lc.Close()
	if err != nil {
		d.Close()
		t.Fatalf("switch addCentral on: %v", err)
	}
	// S1: a pair request is taken only while the owner's pairing dialog is open. Open it once for this run through the
	// local socket; the requests the tests make then go through.
	lc = localclient.New(dir)
	err = lc.Do(context.Background(), http.MethodPost, api.PathPrefix+"/pairing/generate", nil, nil)
	lc.Close()
	if err != nil {
		d.Close()
		t.Fatalf("open the pairing dialog: %v", err)
	}
	ln, err := net.Listen("tcp", qaLoopback)
	if err != nil {
		d.Close()
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- d.Serve(ln) }()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), qaShutdown)
		defer cancel()
		if err := d.Shutdown(ctx); err != nil {
			t.Errorf("shutdown: %v", err)
		}
		if err := <-done; err != nil {
			t.Errorf("serve: %v", err)
		}
		d.Close()
	})
	pin := d.Fingerprint()
	tlsCfg := &tls.Config{
		InsecureSkipVerify: true, //nolint:gosec // self-signed loopback daemon; the pin below is the check
		MinVersion:         tls.VersionTLS12,
		VerifyPeerCertificate: func(raw [][]byte, _ [][]*x509.Certificate) error {
			if len(raw) == 0 {
				return errors.New("server sent no certificate")
			}
			sum := sha256.Sum256(raw[0])
			if !strings.EqualFold(hex.EncodeToString(sum[:]), pin) {
				return fmt.Errorf("certificate does not match the daemon fingerprint %s", pin)
			}
			return nil
		},
	}
	client := &http.Client{Timeout: qaTimeout, Transport: &http.Transport{TLSClientConfig: tlsCfg}}
	t.Cleanup(client.CloseIdleConnections)
	return &qaServer{t: t, addr: ln.Addr().String(), client: client}
}

// call sends one request and returns the status and the raw body.
func (s *qaServer) call(method, path, token string, body any, headers map[string]string) (int, []byte) {
	s.t.Helper()
	var rd io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			s.t.Fatal(err)
		}
		rd = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, "https://"+s.addr+api.PathPrefix+path, rd)
	if err != nil {
		s.t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		s.t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		s.t.Fatal(err)
	}
	return resp.StatusCode, raw
}

// proof takes a fresh challenge and signs it with the phone's key.
func (s *qaServer) proof(p qaPhone) (string, string) {
	s.t.Helper()
	status, raw := s.call(http.MethodPost, "/auth/challenge", "", nil, nil)
	var ch api.ChallengeResponse
	if err := json.Unmarshal(raw, &ch); status != http.StatusOK || err != nil || ch.Nonce == "" {
		s.t.Fatalf("challenge = %d %s (%v)", status, raw, err)
	}
	sig := ed25519.Sign(p.priv, []byte(security.DeviceProofMessageV2(ch.CertFingerprint, ch.Nonce)))
	return ch.Nonce, base64.StdEncoding.EncodeToString(sig)
}

// deviceFields is the part of every pairing body that proves the phone's key.
func (s *qaServer) deviceFields(p qaPhone) map[string]any {
	s.t.Helper()
	nonce, sig := s.proof(p)
	return map[string]any{
		"deviceLabel":     p.label,
		"deviceId":        p.id,
		"devicePublicKey": base64.StdEncoding.EncodeToString(p.pub),
		"nonce":           nonce,
		"signature":       sig,
	}
}

// redeem posts a pairing body with extra fields and returns the pairing answer.
func (s *qaServer) redeem(path string, p qaPhone, extra map[string]any) api.PairResponse {
	s.t.Helper()
	body := s.deviceFields(p)
	for k, v := range extra {
		body[k] = v
	}
	status, raw := s.call(http.MethodPost, path, "", body, nil)
	var pr api.PairResponse
	if err := json.Unmarshal(raw, &pr); status != http.StatusOK || err != nil || pr.DeviceToken == "" {
		s.t.Fatalf("POST %s = %d %s (%v)", path, status, raw, err)
	}
	return pr
}

// pairWithCode redeems a device code at POST /pair.
func (s *qaServer) pairWithCode(p qaPhone, code string) api.PairResponse {
	s.t.Helper()
	return s.redeem("/pair", p, map[string]any{"pairingCode": code})
}

// registerOwner redeems an owner code at POST /register, which creates the account.
func (s *qaServer) registerOwner(p qaPhone, code, username string) api.PairResponse {
	s.t.Helper()
	return s.redeem("/register", p, map[string]any{"pairingCode": code, "username": username, "password": qaPassword})
}

// requestApproval opens an approve-on-PC request and reveals the phone's nonce, which
// puts the request in the owner's pending list. It returns the request id and the nonce.
func (s *qaServer) requestApproval(p qaPhone) (string, string) {
	s.t.Helper()
	nonce, sig := s.proof(p)
	nonceBytes := make([]byte, qaNonceBytes)
	if _, err := rand.Read(nonceBytes); err != nil {
		s.t.Fatal(err)
	}
	commit := sha256.Sum256(nonceBytes)
	body := map[string]any{
		"deviceLabel":       p.label,
		"deviceId":          p.id,
		"devicePublicKey":   base64.StdEncoding.EncodeToString(p.pub),
		"nonce":             nonce,
		"signature":         sig,
		"clientNonceCommit": hex.EncodeToString(commit[:]),
	}
	status, raw := s.call(http.MethodPost, "/pair/request", "", body, nil)
	var created struct {
		RequestID string `json:"requestId"`
	}
	if err := json.Unmarshal(raw, &created); status != http.StatusOK || err != nil || created.RequestID == "" {
		s.t.Fatalf("POST /pair/request = %d %s (%v)", status, raw, err)
	}
	clientNonce := hex.EncodeToString(nonceBytes)
	status, raw = s.call(http.MethodPost, "/pair/request/"+created.RequestID+"/reveal", "", map[string]any{"clientNonce": clientNonce}, nil)
	if status != http.StatusOK {
		s.t.Fatalf("reveal = %d %s", status, raw)
	}
	return created.RequestID, clientNonce
}

// poll is the phone's GET /pair/request/{id}, proven by its nonce header.
func (s *qaServer) poll(requestID, clientNonce string) (int, string) {
	s.t.Helper()
	status, raw := s.call(http.MethodGet, "/pair/request/"+requestID, "", nil, map[string]string{pairing.PollNonceHeader: clientNonce})
	return status, string(raw)
}

// qaSetupOwner creates the owner account the way a phone does: the owner code from
// pair -json (no account yet) is redeemed at POST /register. The daemon keeps running
// on the data directory until the test ends.
func qaSetupOwner(t *testing.T) (string, *qaServer) {
	t.Helper()
	dir := qaDataDir(t)
	m := qaObject(t, qaMustRun(t, "pair", "-json", "--offline")) // no daemon yet
	username := qaStr(t, qaMap(t, m, "qrPayload"), "username")
	s := qaStart(t, dir)
	s.registerOwner(newQAPhone(t, qaOwnerID, qaOwnerLabel), qaStr(t, m, "pairingCode"), username)
	return dir, s
}

// qaLiveCode mints a device pairing code on the data directory a running daemon holds, with the live branch of
// daemon.RunPair. The command `pair -json` no longer serves this: it goes through the daemon and closes its QR before
// it exits (FR-17), so the code it prints cannot be used afterwards.
func qaLiveCode(t *testing.T) map[string]any {
	t.Helper()
	var out bytes.Buffer
	if err := daemon.RunPair(daemon.DefaultDataDir(), daemon.PairOptions{JSON: true}, &out); err != nil {
		t.Fatalf("RunPair on the running daemon's directory: %v", err)
	}
	return qaObject(t, out.String())
}

// qaPairPhone pairs a phone with a device code from pair -json and returns the phone
// and its pairing answer (the device token).
func qaPairPhone(t *testing.T, s *qaServer, id, label string) (qaPhone, api.PairResponse) {
	t.Helper()
	code := qaStr(t, qaLiveCode(t), "pairingCode")
	p := newQAPhone(t, id, label)
	resp := s.pairWithCode(p, code)
	// The agent assigns the device row its own id; the id the phone sent is only its client id.
	p.id = resp.DeviceID
	return p, resp
}

// ---- R1: pair -json ----

// catches: pair prints text instead of one JSON object, or the owner code lacks username.
func TestQAReq1_PairJSONOwnerCodeOnFreshDir(t *testing.T) {
	dir := qaDataDir(t)
	m := qaObject(t, qaMustRun(t, "pair", "-json", "--offline")) // no daemon yet
	qaCheckCodeShape(t, m)
	u, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	if got := qaStr(t, qaMap(t, m, "qrPayload"), "username"); got != u.Username {
		t.Errorf("owner code qrPayload.username = %q, want the signed-in user %q", got, u.Username)
	}
	// catches: the printed owner code is not accepted by the pairing service of this data dir.
	s := qaStart(t, dir)
	s.registerOwner(newQAPhone(t, qaOwnerID, qaOwnerLabel), qaStr(t, m, "pairingCode"), u.Username)
}

// catches: a device code carries a username, or the code is refused by the server.
func TestQAReq1_PairJSONDeviceCodeOnceAnAccountExists(t *testing.T) {
	_, s := qaSetupOwner(t)
	m := qaLiveCode(t)
	qaCheckCodeShape(t, m)
	if u, ok := qaMap(t, m, "qrPayload")["username"]; ok && u != "" {
		t.Errorf("device code carries qrPayload.username %v, want none", u)
	}
	s.pairWithCode(newQAPhone(t, qaPhoneID, qaPhoneLabel), qaStr(t, m, "pairingCode"))
}

// catches: -ttl is ignored, so expiresInSeconds does not follow it.
func TestQAReq1_TTLSetsExpiresInSeconds(t *testing.T) {
	qaDataDir(t)
	for ttl, want := range map[string]float64{"90s": 90, "1800s": 1800} {
		m := qaObject(t, qaMustRun(t, "pair", "-json", "--offline", "-ttl", ttl))
		if got := qaNum(t, m, "expiresInSeconds"); got != want {
			t.Errorf("pair -json -ttl %s: expiresInSeconds = %v, want %v", ttl, got, want)
		}
	}
}

// ---- R2: devices -json, revoke, remove, unknown id ----

// catches: a listed device lacks a field R2 names, or its id, label or revoked state is wrong.
func TestQAReq2_DevicesJSONListsPairedDevices(t *testing.T) {
	dir, s := qaSetupOwner(t)
	phone, _ := qaPairPhone(t, s, qaPhoneID, qaPhoneLabel)
	if _, err := os.Stat(filepath.Join(dir, qaDBName)); err != nil {
		t.Errorf("the devices are not in %s: %v", qaDBName, err)
	}
	row := qaSnapshot(t, phone.id)
	for _, k := range []string{"id", "label", "created", "lastSeen", "revoked", "jailRoot", "readOnly"} {
		if _, ok := row[k]; !ok {
			t.Errorf("devices -json row has no %q: %v", k, row)
		}
	}
	for _, k := range qaGrantKeys {
		if _, ok := row[k]; !ok {
			t.Errorf("devices -json row has no grant %q: %v", k, row)
		}
	}
	if row["id"] != phone.id {
		t.Errorf("id = %v, want %s", row["id"], phone.id)
	}
	if row["label"] != qaPhoneLabel {
		t.Errorf("label = %v, want %q", row["label"], qaPhoneLabel)
	}
	if qaFlag(t, row, "revoked") {
		t.Errorf("a freshly paired device is listed as revoked")
	}
}

// catches: revoke does not set revoked, or the revoked device's token is still accepted.
func TestQAReq2_RevokeSetsRevokedAndTheTokenFails(t *testing.T) {
	_, s := qaSetupOwner(t)
	phone, pr := qaPairPhone(t, s, qaPhoneID, qaPhoneLabel)
	if status, raw := s.call(http.MethodGet, "/devices", pr.DeviceToken, nil, nil); status != http.StatusOK {
		t.Fatalf("before revoke the phone's token gets %d %s; nothing to revoke", status, raw)
	}
	qaMustRun(t, "revoke", phone.id)
	if !qaFlag(t, qaSnapshot(t, phone.id), "revoked") {
		t.Errorf("revoke did not set revoked on %s", phone.id)
	}
	if status, raw := s.call(http.MethodGet, "/devices", pr.DeviceToken, nil, nil); status == http.StatusOK {
		t.Errorf("revoked phone's token still gets 200 on GET /devices: %s", raw)
	}
}

// catches: remove leaves the row in devices -json.
func TestQAReq2_RemoveDeletesTheRow(t *testing.T) {
	_, s := qaSetupOwner(t)
	phone, _ := qaPairPhone(t, s, qaPhoneID, qaPhoneLabel)
	qaSnapshot(t, phone.id)
	qaMustRun(t, "remove", phone.id)
	if row := qaRow(qaDevices(t), phone.id); row != nil {
		t.Errorf("remove left the row in devices -json: %v", row)
	}
}

// catches: an unknown id exits 0, or fails with nothing on stderr.
func TestQAReq2_UnknownIdIsAnErrorOnStderr(t *testing.T) {
	qaSetupOwner(t)
	for _, verb := range []string{"revoke", "remove"} {
		code, _, errOut := qaRun(t, verb, "qa-no-such-device")
		if code != qaExitError {
			t.Errorf("%s of an unknown id: exit %d, want %d", verb, code, qaExitError)
		}
		if strings.TrimSpace(errOut) == "" {
			t.Errorf("%s of an unknown id: nothing on stderr", verb)
		}
	}
}

// ---- R3: allow, readonly, apps, jail ----

// catches: allow ignores the list, or changes a field other than the grants.
func TestQAReq3_AllowSetsExactlyTheNamedGrants(t *testing.T) {
	_, s := qaSetupOwner(t)
	phone, _ := qaPairPhone(t, s, qaPhoneID, qaPhoneLabel)
	steps := []struct {
		csv   string
		words []string
	}{
		{qaAllWords, []string{"browse", "download", "upload", "modify", "delete", "share"}},
		{"none", nil},
		{"upload", []string{"upload"}},
	}
	for _, st := range steps {
		before := qaSnapshot(t, phone.id)
		qaMustRun(t, "allow", phone.id, st.csv)
		after := qaSnapshot(t, phone.id)
		for key, want := range qaWantGrants(st.words...) {
			if got := qaFlag(t, after, key); got != want {
				t.Errorf("allow %s: %s = %v, want %v", st.csv, key, got, want)
			}
		}
		qaOnlyChanged(t, before, after, append(append([]string{}, qaGrantKeys...), qaGrantAliases...)...)
	}
}

// catches: a bad word is applied in part, or is accepted with exit 0.
func TestQAReq3_BadWordsAreRefusedAndChangeNothing(t *testing.T) {
	_, s := qaSetupOwner(t)
	phone, _ := qaPairPhone(t, s, qaPhoneID, qaPhoneLabel)
	qaMustRun(t, "allow", phone.id, "download")
	before := qaSnapshot(t, phone.id)
	refused := [][]string{
		{"allow", phone.id, "bogus"},
		{"allow", phone.id, "browse,bogus"},
		{"readonly", phone.id, "maybe"},
		{"apps", phone.id, "maybe", "on"},
		{"apps", phone.id, "on", "maybe"},
	}
	for _, args := range refused {
		code, _, _ := qaRun(t, args...)
		if code == qaExitOK {
			t.Errorf("%v: exit 0, want a refusal", args)
		}
		if after := qaSnapshot(t, phone.id); !reflect.DeepEqual(before, after) {
			t.Errorf("%v was refused but changed the device:\nbefore %v\nafter  %v", args, before, after)
		}
	}
}

// catches: readonly changes another field, or on/off do not map to true/false.
func TestQAReq3_ReadonlyChangesOnlyReadOnly(t *testing.T) {
	_, s := qaSetupOwner(t)
	phone, _ := qaPairPhone(t, s, qaPhoneID, qaPhoneLabel)
	for _, st := range []struct {
		word string
		want bool
	}{{"on", true}, {"off", false}} {
		before := qaSnapshot(t, phone.id)
		qaMustRun(t, "readonly", phone.id, st.word)
		after := qaSnapshot(t, phone.id)
		if got := qaFlag(t, after, "readOnly"); got != st.want {
			t.Errorf("readonly %s: readOnly = %v, want %v", st.word, got, st.want)
		}
		qaOnlyChanged(t, before, after, "readOnly")
	}
}

// catches: apps sets one of viewApps and launchApps from the wrong word, or changes grants.
func TestQAReq3_AppsSetsViewAndLaunchTogether(t *testing.T) {
	_, s := qaSetupOwner(t)
	phone, _ := qaPairPhone(t, s, qaPhoneID, qaPhoneLabel)
	for _, st := range []struct {
		view, launch         string
		wantView, wantLaunch bool
	}{
		{"on", "off", true, false},
		{"on", "on", true, true},
	} {
		before := qaSnapshot(t, phone.id)
		qaMustRun(t, "apps", phone.id, st.view, st.launch)
		after := qaSnapshot(t, phone.id)
		if got := qaFlag(t, after, "viewApps"); got != st.wantView {
			t.Errorf("apps %s %s: viewApps = %v, want %v", st.view, st.launch, got, st.wantView)
		}
		if got := qaFlag(t, after, "launchApps"); got != st.wantLaunch {
			t.Errorf("apps %s %s: launchApps = %v, want %v", st.view, st.launch, got, st.wantLaunch)
		}
		qaOnlyChanged(t, before, after, "viewApps", "launchApps")
	}
}

// catches: jail ignores an empty path (not clearing), or accepts a missing folder or a plain file.
func TestQAReq3_JailSetsAndClearsTheFolder(t *testing.T) {
	_, s := qaSetupOwner(t)
	phone, _ := qaPairPhone(t, s, qaPhoneID, qaPhoneLabel)
	// A jail must lie inside the folders the agent shares: the root qaStart passed to the daemon.
	root := filepath.Join(qaShared, "jail-root")
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	before := qaSnapshot(t, phone.id)
	qaMustRun(t, "jail", phone.id, root)
	after := qaSnapshot(t, phone.id)
	if got := qaText(t, after, "jailRoot"); got != root {
		t.Errorf("jail set: jailRoot = %q, want %q", got, root)
	}
	qaOnlyChanged(t, before, after, "jailRoot")

	before = after
	qaMustRun(t, "jail", phone.id, "")
	after = qaSnapshot(t, phone.id)
	if got := qaText(t, after, "jailRoot"); got != "" {
		t.Errorf("jail with an empty path: jailRoot = %q, want cleared", got)
	}
	qaOnlyChanged(t, before, after, "jailRoot")

	file := filepath.Join(t.TempDir(), "plain.txt")
	if err := os.WriteFile(file, []byte("not a folder"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{filepath.Join(root, "no-such-folder"), file} {
		code, _, _ := qaRun(t, "jail", phone.id, bad)
		if code == qaExitOK {
			t.Errorf("jail to %q: exit 0, want a refusal", bad)
		}
		if got := qaText(t, qaSnapshot(t, phone.id), "jailRoot"); got != "" {
			t.Errorf("refused jail to %q still set jailRoot to %q", bad, got)
		}
	}
}

// ---- R4: pair requests, pair accept|reject ----

// catches: pending requests are not listed, accept/reject do not take them out of the list,
// or accept does not approve and reject does not refuse.
func TestQAReq4_PendingRequestsAcceptAndReject(t *testing.T) {
	_, s := qaSetupOwner(t)
	acceptP := newQAPhone(t, "qa-req-accept", "qa accept phone")
	rejectP := newQAPhone(t, "qa-req-reject", "qa reject phone")
	acceptID, acceptNonce := s.requestApproval(acceptP)
	second := *s // a second source: one live request is kept per source
	second.client = fromLoopback(s.client, "127.0.0.2")
	rejectID, rejectNonce := second.requestApproval(rejectP)

	seen := map[string]map[string]any{}
	for _, r := range qaArray(t, qaMustRun(t, "pair", "requests", "-json")) {
		if id, ok := r["id"].(string); ok {
			seen[id] = r
		}
	}
	for _, id := range []string{acceptID, rejectID} {
		if seen[id] == nil {
			t.Errorf("pair requests -json does not list request %s", id)
		}
	}
	if r := seen[acceptID]; r != nil && r["label"] != acceptP.label {
		t.Errorf("pending request label = %v, want %q", r["label"], acceptP.label)
	}

	qaMustRun(t, "pair", "accept", acceptID)
	qaMustRun(t, "pair", "reject", rejectID)

	for _, r := range qaArray(t, qaMustRun(t, "pair", "requests", "-json")) {
		if r["id"] == acceptID || r["id"] == rejectID {
			t.Errorf("request %v is still pending after it was answered", r["id"])
		}
	}

	if status, body := s.poll(acceptID, acceptNonce); status != http.StatusOK || !strings.Contains(body, "deviceToken") {
		t.Errorf("accepted request: poll = %d %s, want a device token", status, body)
	}
	if status, body := s.poll(rejectID, rejectNonce); status == http.StatusOK && strings.Contains(body, "deviceToken") {
		t.Errorf("rejected request: poll = %d %s, want no device token", status, body)
	}
}

// ---- R5: audit -json -n ----

// catches: -n is ignored (more than n entries), or entries are not newest first.
func TestQAReq5_AuditIsNewestFirstAndAtMostN(t *testing.T) {
	_, s := qaSetupOwner(t)
	phone, _ := qaPairPhone(t, s, qaPhoneID, qaPhoneLabel)
	qaMustRun(t, "revoke", phone.id)
	full := qaArray(t, qaMustRun(t, "audit", "-json", "-n", "500"))
	if len(full) < 2 {
		t.Fatalf("need at least 2 audit entries to test -n, got %d", len(full))
	}
	for i, e := range full {
		for _, k := range []string{"id", "at", "action", "actor", "detail"} {
			if _, ok := e[k]; !ok {
				t.Errorf("entry %d has no %q: %v", i, k, e)
			}
		}
		// target is the device, path or label an action applied to; the owner's dialog (pairing_code_minted) has none (openapi AuditEntry).
		if _, ok := e["target"]; !ok && e["action"] != "pairing_code_minted" {
			t.Errorf("entry %d has no \"target\": %v", i, e)
		}
		if i > 0 && qaNum(t, full[i-1], "id") <= qaNum(t, e, "id") {
			t.Errorf("entry %d (id %v) is not newer than entry %d (id %v): not newest first", i-1, full[i-1]["id"], i, e["id"])
		}
	}
	for _, n := range []int{1, 2} {
		got := qaArray(t, qaMustRun(t, "audit", "-json", "-n", strconv.Itoa(n)))
		if len(got) > n {
			t.Errorf("-n %d printed %d entries", n, len(got))
		}
		if len(got) == 0 {
			t.Errorf("-n %d printed no entries, but %d exist", n, len(full))
			continue
		}
		for i := range got {
			if i >= len(full) || !reflect.DeepEqual(got[i], full[i]) {
				t.Errorf("-n %d entry %d is not the %d-th newest entry", n, i, i+1)
				break
			}
		}
	}
}

// ---- R6: info -json, unknown subcommand ----

// catches: info misses a key, reports another data dir, or an empty version.
func TestQAReq6_InfoJSONReportsDataDirDatabaseAndVersion(t *testing.T) {
	dir := qaDataDir(t)
	m := qaObject(t, qaMustRun(t, "info", "-json"))
	if got := qaStr(t, m, "dataDir"); got != dir {
		t.Errorf("dataDir = %q, want the data directory in use %q", got, dir)
	}
	if got := qaStr(t, m, "database"); !strings.HasSuffix(got, qaDBName) {
		t.Errorf("database = %q, want %s (a bare name or a path ending in it)", got, qaDBName)
	}
	if got := qaStr(t, m, "version"); got == "" {
		t.Errorf("version is empty")
	}
}

// catches: an unknown subcommand exits 0 or 1 instead of the usage status 2.
func TestQAReq6_UnknownSubcommandExitsTwo(t *testing.T) {
	qaDataDir(t)
	code, _, _ := qaRun(t, "frobnicate")
	if code != qaExitUsage {
		t.Errorf("unknown subcommand: exit %d, want %d", code, qaExitUsage)
	}
}
