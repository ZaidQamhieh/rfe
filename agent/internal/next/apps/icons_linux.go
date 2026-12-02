//go:build linux

package apps

// platformIcons serves icons from the XDG icon themes, the same data
// directories the catalog reads.
func platformIcons() IconSource { return &xdgIcons{dirs: newXDGLister().dataDirs()} }
