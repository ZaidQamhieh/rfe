package apps

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/authz"
)

// CodeIconNotAvailable is the error code of an app that has no icon the host can
// serve (openapi GET /apps/{id}/icon 404).
const CodeIconNotAvailable = "NOT_AVAILABLE"

const (
	// maxIconBytes bounds one icon file; a larger file is treated as absent.
	maxIconBytes = 512 << 10
	// DefaultIconAttempts is the icon reads a device may make per window: a
	// catalog screen asks for one icon per row.
	DefaultIconAttempts = 600
	// iconListingTTL is how long a listing made for icon reads is reused.
	iconListingTTL = 30 * time.Second

	mimePNG = "image/png"
	mimeSVG = "image/svg+xml"
)

// ErrIconNotAvailable is returned when an app has no icon to serve.
var ErrIconNotAvailable = &Error{Code: CodeIconNotAvailable, Status: http.StatusNotFound, Message: "this app has no icon available"}

// ErrNoIcon is what an IconSource returns for a name it cannot resolve.
var ErrNoIcon = errors.New("apps: no icon found")

// Icon is one icon image: PNG or SVG bytes and their media type.
type Icon struct {
	Data        []byte
	ContentType string
}

// IconSource turns a catalog icon name (already a plain theme name) into an
// image. It returns ErrNoIcon when there is none.
type IconSource interface {
	Icon(ctx context.Context, name string) (Icon, error)
}

// noIcons is the source of a platform without icon support.
type noIcons struct{}

func (noIcons) Icon(context.Context, string) (Icon, error) { return Icon{}, ErrNoIcon }

// Icon returns the icon image of the app with opaque id rawID for caller p. It
// needs ViewApps, counts against the caller's icon budget and only serves the
// icon of an app the host has just listed, named by the catalog entry, never by
// the caller.
func (s *Service) Icon(ctx context.Context, p authz.Principal, pol authz.Policy, rawID string) (Icon, error) {
	if d := authz.Decide(p, authz.ActionViewApps, authz.Target{}, pol); !d.Allowed {
		return Icon{}, denied(d, CodeViewDenied)
	}
	id, valid := canonicalID(rawID)
	if !valid {
		return Icon{}, ErrBadAppID
	}
	if !s.allowed(ctx, id) {
		return Icon{}, ErrAppNotAllowed
	}
	if !s.icons.allow(p.DeviceID, s.cfg.Now()) {
		return Icon{}, ErrCatalogRateLimited
	}
	listings, err := s.iconListing(ctx)
	if err != nil {
		return Icon{}, listError(err)
	}
	for _, l := range listings {
		if l.ID != id {
			continue
		}
		if l.Icon == "" {
			return Icon{}, ErrIconNotAvailable
		}
		ic, err := s.cfg.Icons.Icon(ctx, l.Icon)
		if errors.Is(err, ErrNoIcon) {
			return Icon{}, ErrIconNotAvailable
		}
		if err != nil {
			return Icon{}, err
		}
		return ic, nil
	}
	return Icon{}, ErrAppNotFound
}

// iconCache holds the listing a run of icon reads shares.
type iconCache struct {
	mu   sync.Mutex
	at   time.Time
	apps []Listing
}

// iconListing returns the normalized listing, reusing one made in the last
// iconListingTTL so a screen of icons does not rescan the host per row.
func (s *Service) iconListing(ctx context.Context) ([]Listing, error) {
	s.iconCache.mu.Lock()
	defer s.iconCache.mu.Unlock()
	now := s.cfg.Now()
	if s.iconCache.apps != nil && now.Sub(s.iconCache.at) < iconListingTTL {
		return s.iconCache.apps, nil
	}
	_, listings, err := s.cfg.Lister.List(ctx)
	if err != nil {
		return nil, err
	}
	s.iconCache.apps = append([]Listing{}, normalize(listings)...)
	s.iconCache.at = now
	return s.iconCache.apps, nil
}

// xdgIcons resolves icon names against the icon themes in XDG data directories.
type xdgIcons struct {
	dirs []string // data directories, highest priority first
}

// iconSizes is the order sizes are tried: a mid-size raster first, which is
// sharp on a phone list without being heavy.
var iconSizes = []int{128, 256, 96, 64, 192, 72, 48, 512, 32, 24, 22, 16}

// preferredThemes are searched first, in this order.
var preferredThemes = []string{"hicolor", "breeze", "Adwaita"}

// Icon finds the best PNG, else SVG, else pixmap for name.
func (x *xdgIcons) Icon(_ context.Context, name string) (Icon, error) {
	name = strings.TrimSuffix(strings.TrimSuffix(name, ".png"), ".svg")
	if name == "" || len(name) > maxIconNameLen || !safeIconNamePattern.MatchString(name) {
		return Icon{}, ErrNoIcon
	}
	for _, dir := range x.dirs {
		for _, theme := range iconThemes(filepath.Join(dir, "icons")) {
			base := filepath.Join(dir, "icons", theme)
			for _, size := range iconSizes {
				s := strconv.Itoa(size)
				for _, p := range []string{filepath.Join(base, s+"x"+s, "apps", name+".png"), filepath.Join(base, "apps", s, name+".png")} {
					if ic, ok := readIcon(p, mimePNG); ok {
						return ic, nil
					}
				}
			}
		}
	}
	for _, dir := range x.dirs {
		for _, theme := range iconThemes(filepath.Join(dir, "icons")) {
			base := filepath.Join(dir, "icons", theme)
			paths := []string{filepath.Join(base, "scalable", "apps", name+".svg")}
			for _, size := range iconSizes {
				paths = append(paths, filepath.Join(base, "apps", strconv.Itoa(size), name+".svg"))
			}
			for _, p := range paths {
				if ic, ok := readIcon(p, mimeSVG); ok {
					return ic, nil
				}
			}
		}
	}
	for _, dir := range x.dirs {
		if ic, ok := readIcon(filepath.Join(dir, "pixmaps", name+".png"), mimePNG); ok {
			return ic, nil
		}
		if ic, ok := readIcon(filepath.Join(dir, "pixmaps", name+".svg"), mimeSVG); ok {
			return ic, nil
		}
	}
	return Icon{}, ErrNoIcon
}

// iconThemes lists the theme folders of an icons directory, the preferred ones
// first and the rest sorted.
func iconThemes(iconsDir string) []string {
	entries, err := os.ReadDir(iconsDir)
	if err != nil {
		return nil
	}
	have := map[string]bool{}
	for _, e := range entries {
		if e.IsDir() || e.Type()&os.ModeSymlink != 0 {
			have[e.Name()] = true
		}
	}
	var out, rest []string
	for _, t := range preferredThemes {
		if have[t] {
			out = append(out, t)
			delete(have, t)
		}
	}
	for t := range have {
		rest = append(rest, t)
	}
	sort.Strings(rest)
	return append(out, rest...)
}

// readIcon reads path when it is a non-empty regular file of at most maxIconBytes.
func readIcon(path, contentType string) (Icon, bool) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxIconBytes || info.Size() == 0 {
		return Icon{}, false
	}
	data, err := os.ReadFile(path)
	if err != nil || len(data) > maxIconBytes {
		return Icon{}, false
	}
	return Icon{Data: data, ContentType: contentType}, true
}
