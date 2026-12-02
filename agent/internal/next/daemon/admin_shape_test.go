package daemon

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// frozenDeviceKeys are the keys of one device in `devices --json`. The set is frozen for a release (Q10 a): scripts
// read canBrowse and the other can... keys, and the API's own keys stay beside them. Adding a key is allowed;
// renaming or dropping one is not, so this list only ever grows.
var frozenDeviceKeys = []string{
	"id", "label", "created", "lastSeen", "revoked", "current", "lastAddress", "lastVersion", "jailRoot",
	"readOnly", "viewApps", "launchApps", "browse", "download", "upload", "modify", "delete", "share", "wake",
	"viaLogin",
	"canBrowse", "canDownload", "canUpload", "canModify", "canDelete", "canShare",
}

// TestAdminDeviceJSONKeysAreFrozen fails when a key of the printed device is renamed or removed, and when a can...
// key stops following its API grant.
func TestAdminDeviceJSONKeysAreFrozen(t *testing.T) {
	d := api.DeviceJSON{
		ID: "d1", Browse: true, Download: true, Upload: false, Modify: true, Delete: false, Share: true, Wake: true,
	}
	raw, err := json.Marshal(adminDeviceFromAPI(d))
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	for _, k := range frozenDeviceKeys {
		if _, ok := got[k]; !ok {
			t.Errorf("devices --json lost the key %q (keys: %s)", k, raw)
		}
	}
	for can, want := range map[string]bool{
		"canBrowse": true, "canDownload": true, "canUpload": false, "canModify": true, "canDelete": false, "canShare": true,
	} {
		if got[can] != want {
			t.Errorf("%s = %v, want %v", can, got[can], want)
		}
	}
	if got["wake"] != true {
		t.Errorf("wake = %v, want the API value true", got["wake"])
	}
}

// TestAdminDeviceOfAndFromAPIAgree: the offline path (a stored device) and the online path (an API device) print
// the same set of keys.
func TestAdminDeviceOfAndFromAPIAgree(t *testing.T) {
	keysOf := func(v any) []string {
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		keys := make([]string, 0, len(m))
		for k := range m {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		return keys
	}
	offline, online := keysOf(adminDeviceOf(store.Device{ID: "x"})), keysOf(adminDeviceFromAPI(api.DeviceJSON{ID: "x"}))
	if !slices.Equal(offline, online) {
		t.Errorf("offline keys %v differ from online keys %v", offline, online)
	}
}
