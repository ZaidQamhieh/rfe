//go:build !linux && !darwin && !windows

package datalock

// checkLocalFS cannot tell a network file system on this platform, so it accepts every directory.
func checkLocalFS(string) error { return nil }
