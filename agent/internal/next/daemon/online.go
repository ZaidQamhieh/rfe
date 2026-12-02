package daemon

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"

	"github.com/ZaidQamhieh/rfe/agent/internal/localclient"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/api"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/apps"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
)

// AdminOps is the set of operations the admin command line performs on an agent: devices, the app allowlist, pairing requests and the audit log.
type AdminOps interface {
	Devices(out io.Writer) error
	Audit(out io.Writer, n int) error
	Revoke(idArg string) error
	Remove(idArg string) error
	Allow(idArg, list string) error
	ReadOnly(idArg string, on bool) error
	Apps(idArg string, view, launch bool) error
	Jail(idArg, path string) error
	AppsPolicy(ctx context.Context, out io.Writer) error
	SetAppsPolicy(restricted bool, allowed []string) error
	PairRequests(out io.Writer) error
	Decide(idArg string, approve bool) error
	Close() error
}

var (
	_ AdminOps = (*Admin)(nil)
	_ AdminOps = (*Online)(nil)
)

// Online sends admin operations to the running daemon over its local socket, as the owner of this PC.
type Online struct {
	c *localclient.Client
}

// OpenOnline returns an Online handle for dataDir's daemon.
// The daemon is contacted by the first command, which fails if it is not running.
func OpenOnline(dataDir string) *Online { return &Online{c: localclient.New(dataDir)} }

// Close releases the connection.
func (o *Online) Close() error {
	o.c.Close()
	return nil
}

// apiPath is the full path of an API route.
func apiPath(parts ...string) string {
	p := api.PathPrefix
	for _, s := range parts {
		p += "/" + s
	}
	return p
}

// devicePatchOut is the body of PATCH /devices/{id}: a nil field is left as it is on the daemon.
type devicePatchOut struct {
	JailRoot   *string `json:"jailRoot,omitempty"`
	ReadOnly   *bool   `json:"readOnly,omitempty"`
	ViewApps   *bool   `json:"viewApps,omitempty"`
	LaunchApps *bool   `json:"launchApps,omitempty"`
	Browse     *bool   `json:"browse,omitempty"`
	Download   *bool   `json:"download,omitempty"`
	Upload     *bool   `json:"upload,omitempty"`
	Modify     *bool   `json:"modify,omitempty"`
	Delete     *bool   `json:"delete,omitempty"`
	Share      *bool   `json:"share,omitempty"`
	Wake       *bool   `json:"wake,omitempty"`
}

// deviceList reads the devices from the daemon.
func (o *Online) deviceList() ([]api.DeviceJSON, error) {
	var list []api.DeviceJSON
	if err := o.c.Do(context.Background(), http.MethodGet, apiPath("devices"), nil, &list); err != nil {
		return nil, err
	}
	return list, nil
}

// Devices prints every paired device as a JSON array.
func (o *Online) Devices(out io.Writer) error {
	list, err := o.deviceList()
	if err != nil {
		return err
	}
	res := make([]adminDevice, 0, len(list))
	for _, d := range list {
		res = append(res, adminDeviceFromAPI(d))
	}
	return writeJSON(out, res)
}

// deviceID resolves the owner's input to a device id.
func (o *Online) deviceID(arg string) (string, error) {
	if arg == "" {
		return "", fmt.Errorf("%w: the device id is empty", ErrBadArgument)
	}
	list, err := o.deviceList()
	if err != nil {
		return "", err
	}
	ids := make([]string, 0, len(list))
	for _, d := range list {
		ids = append(ids, d.ID)
	}
	return pickDeviceID(arg, ids)
}

// Revoke stops a device's token from working.
func (o *Online) Revoke(idArg string) error {
	id, err := o.deviceID(idArg)
	if err != nil {
		return err
	}
	return o.c.Do(context.Background(), http.MethodDelete, apiPath("devices", url.PathEscape(id)), nil, nil)
}

// Remove deletes a device and its share links.
func (o *Online) Remove(idArg string) error {
	id, err := o.deviceID(idArg)
	if err != nil {
		return err
	}
	return o.c.Do(context.Background(), http.MethodDelete, apiPath("devices", url.PathEscape(id))+"?purge=true", nil, nil)
}

// patch applies p to a device; the daemon refuses a revoked one.
func (o *Online) patch(idArg string, p devicePatchOut) error {
	id, err := o.deviceID(idArg)
	if err != nil {
		return err
	}
	return o.c.Do(context.Background(), http.MethodPatch, apiPath("devices", url.PathEscape(id)), p, nil)
}

// Allow sets the six file grants of a device to exactly the named ones.
func (o *Online) Allow(idArg, list string) error {
	g, err := parseGrants(list)
	if err != nil {
		return err
	}
	wake := wakeNamed(list)
	return o.patch(idArg, devicePatchOut{
		Browse: &g.Browse, Download: &g.Download, Upload: &g.Upload, Modify: &g.Modify, Delete: &g.Delete, Share: &g.Share,
		Wake: &wake,
	})
}

// ReadOnly turns a device's read-only mode on or off.
func (o *Online) ReadOnly(idArg string, on bool) error {
	return o.patch(idArg, devicePatchOut{ReadOnly: &on})
}

// Apps sets whether a device may see the host's apps and whether it may launch them.
func (o *Online) Apps(idArg string, view, launch bool) error {
	return o.patch(idArg, devicePatchOut{ViewApps: &view, LaunchApps: &launch})
}

// Jail confines a device to a folder inside the allowed folders; "" lifts the limit.
func (o *Online) Jail(idArg, path string) error {
	return o.patch(idArg, devicePatchOut{JailRoot: &path})
}

// AppsPolicy prints the app allowlist and the host's full app list as JSON.
// A catalog the daemon cannot read is returned empty; an unreachable daemon is an error.
func (o *Online) AppsPolicy(ctx context.Context, out io.Writer) error {
	var pol api.AppsPolicyJSON
	if err := o.c.Do(ctx, http.MethodGet, apiPath("apps", "policy"), nil, &pol); err != nil {
		return err
	}
	res := appsPolicyOut{Restricted: pol.Restricted, Allowed: pol.Allowed, Apps: []apps.App{}}
	if res.Allowed == nil {
		res.Allowed = []string{}
	}
	var cat apps.Catalog
	err := o.c.Do(ctx, http.MethodGet, apiPath("apps"), nil, &cat)
	var ae *localclient.APIError
	switch {
	case err == nil:
		res.Platform = cat.Platform
		if cat.Apps != nil {
			res.Apps = cat.Apps
		}
	case !errors.As(err, &ae):
		return err
	}
	return writeJSON(out, res)
}

// SetAppsPolicy stores the allowlist: restricted turns it on or off, allowed replaces the list. Every id must have
// the shape of an app id.
func (o *Online) SetAppsPolicy(restricted bool, allowed []string) error {
	for _, id := range allowed {
		if !apps.ValidID(id) {
			return fmt.Errorf("%w: %q is not an app id", ErrBadArgument, id)
		}
	}
	if allowed == nil {
		allowed = []string{}
	}
	body := struct {
		Restricted bool     `json:"restricted"`
		Allowed    []string `json:"allowed"`
	}{restricted, allowed}
	return o.c.Do(context.Background(), http.MethodPut, apiPath("apps", "policy"), body, nil)
}

// pending reads the waiting pairing requests from the daemon.
func (o *Online) pending() ([]pendingOut, error) {
	var res struct {
		Requests []pendingOut `json:"requests"`
	}
	if err := o.c.Do(context.Background(), http.MethodGet, apiPath("pair", "requests"), nil, &res); err != nil {
		return nil, err
	}
	if res.Requests == nil {
		res.Requests = []pendingOut{}
	}
	return res.Requests, nil
}

// PairRequests prints the pairing requests waiting for an answer as a JSON array.
func (o *Online) PairRequests(out io.Writer) error {
	list, err := o.pending()
	if err != nil {
		return err
	}
	return writeJSON(out, list)
}

// Decide approves or rejects the waiting request whose id starts with idArg (any request when idArg is empty and
// only one waits). Zero or several matches is an error.
func (o *Online) Decide(idArg string, approve bool) error {
	list, err := o.pending()
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(list))
	for _, p := range list {
		ids = append(ids, p.ID)
	}
	id, err := pickPending(idArg, ids)
	if err != nil {
		return err
	}
	verb := "reject"
	if approve {
		verb = "approve"
	}
	return o.c.Do(context.Background(), http.MethodPost, apiPath("pair", "requests", url.PathEscape(id), verb), nil, nil)
}

// Audit prints the newest n audit entries (the daemon's default page when n is out of range) as a JSON array.
func (o *Online) Audit(out io.Writer, n int) error {
	var page struct {
		Entries []audit.Entry `json:"entries"`
	}
	path := apiPath("audit") + "?limit=" + strconv.Itoa(n)
	if err := o.c.Do(context.Background(), http.MethodGet, path, nil, &page); err != nil {
		return err
	}
	if page.Entries == nil {
		page.Entries = []audit.Entry{}
	}
	return writeJSON(out, page.Entries)
}
