//go:build !(linux || darwin || freebsd || netbsd || openbsd || dragonfly)

package minclient

// lockFile takes the write lock on path by exclusive file creation, for systems without flock.
func lockFile(path string) (func(), error) { return lockExcl(path) }
