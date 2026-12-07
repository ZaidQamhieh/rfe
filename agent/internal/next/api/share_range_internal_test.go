package api

import "testing"

func TestIsPartialRange(t *testing.T) {
	for v, want := range map[string]bool{
		"": false, "bytes=0-": false, " bytes=0- ": false, // a whole-file fetch uses the link up like a plain GET
		"bytes=0-0": true, "bytes=5-": true, "bytes=0-99": true, "bytes=-10": true,
	} {
		if got := isPartialRange(v); got != want {
			t.Errorf("isPartialRange(%q) = %v; want %v", v, got, want)
		}
	}
}
