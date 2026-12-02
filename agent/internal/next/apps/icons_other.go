//go:build !linux

package apps

// platformIcons: only Linux resolves icons for now; clients show a generic one.
func platformIcons() IconSource { return noIcons{} }
