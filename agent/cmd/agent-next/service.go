package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/ZaidQamhieh/rfe/agent/internal/svc"
)

// Service subcommand words and the one flag install takes.
const (
	cmdInstall   = "install"
	cmdUninstall = "uninstall"
	cmdStart     = "start"
	cmdStop      = "stop"

	flagLauncher = "-launcher"
)

// launcherRootName is the per-user folder a supervised install is built in, beside the data folder.
const launcherRootName = svc.LauncherRootName

// runInstall registers the agent with the OS supervisor so it starts at login, without root.
// With -launcher it first builds the supervised install.
func runInstall(args []string, _, _ io.Writer) error {
	useLauncher := false
	switch {
	case len(args) == 1 && args[0] == flagLauncher:
		useLauncher = true
	case len(args) > 0:
		return fmt.Errorf("install takes only %s (supervised install with automatic rollback): the service uses the standard data folder", flagLauncher)
	}
	exe, err := resolveExecutable()
	if err != nil {
		return err
	}
	if useLauncher {
		home, err := os.UserHomeDir()
		if err != nil {
			return err
		}
		if exe, err = svc.AdoptLauncher(filepath.Dir(exe), filepath.Join(home, launcherRootName), version); err != nil {
			return err
		}
	}
	return svc.Install(exe)
}

func runUninstall(_ []string, _, _ io.Writer) error { return svc.Uninstall() }
func runStart(_ []string, _, _ io.Writer) error     { return svc.Start() }
func runStop(_ []string, _, _ io.Writer) error      { return svc.Stop() }

// resolveExecutable returns the symlink-resolved path of the running binary.
func resolveExecutable() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", errors.Join(errors.New("resolve own executable path"), err)
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return exe, nil
}
