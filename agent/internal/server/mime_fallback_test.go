package server

import "testing"

// TestSidecarEntryMimeMatchesFsops checks the sidecar wire path gives the same
// MIME type as the fsops helper it now shares, including the octet-stream
// fallback for unknown or missing extensions and no MIME type for directories.
func TestSidecarEntryMimeMatchesFsops(t *testing.T) {
	cases := []struct {
		path  string
		isDir bool
		want  string
	}{
		{"/srv/a.png", false, "image/png"},
		{"/srv/b.unknown-ext", false, "application/octet-stream"},
		{"/srv/noext", false, "application/octet-stream"},
		{"/srv/dir.png", true, ""},
	}
	for _, tc := range cases {
		w := wireEntry{Path: tc.path, IsDir: tc.isDir}
		e := w.toEntry()
		if e.MimeType != tc.want {
			t.Errorf("toEntry(%q, dir=%v).MimeType = %q, want %q", tc.path, tc.isDir, e.MimeType, tc.want)
		}
	}
}
