//go:build !linux

package apps

// platformProcesses: only Linux tracks running apps for now.
func platformProcesses() ProcessSource { return noProcesses{} }
