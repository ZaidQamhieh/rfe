package main

import (
	"fmt"
	"github.com/ZaidQamhieh/rfe/agent/internal/svc"
	"os"
	"path/filepath"
)

// cmdInstall registers the agent to start at login, per user and without root or admin: a systemd --user unit on Linux, a LaunchAgent on macOS, or a Scheduled Task on Windows.
func cmdInstall(args []string) error {
	// Only -launcher is accepted, and a RFE_DATA_DIR that differs from the standard data folder is refused.
	useLauncher := false
	if len(args) == 1 && args[0] == "-launcher" {
		useLauncher = true
	} else if len(args) > 0 {
		return fmt.Errorf("install takes only -launcher (supervised install with automatic rollback): the service uses the standard data folder (~/.rfe)")
	}
	moveLegacyInstall(false)
	if home, herr := os.UserHomeDir(); herr == nil && filepath.Clean(defaultDataDir()) != filepath.Join(home, dataDirName) {
		return fmt.Errorf("the service uses the standard data folder %q; clear RFE_DATA_DIR before installing", filepath.Join(home, dataDirName))
	}
	exe, err := resolveExecutable()
	if err != nil {
		return err
	}
	if useLauncher {
		home, herr := os.UserHomeDir()
		if herr != nil {
			return herr
		}
		if exe, err = svc.AdoptLauncher(filepath.Dir(exe), filepath.Join(home, svc.LauncherRootName), version); err != nil {
			return err
		}
	}
	return svc.Install(exe)
}

// cmdUninstall removes the auto-start setup.
func cmdUninstall(args []string) error {
	return svc.Uninstall()
}

// cmdStart starts the already-installed user-level service.
func cmdStart(args []string) error {
	return svc.Start()
}

// cmdStop stops the service while keeping its start-at-login registration.
func cmdStop(args []string) error {
	return svc.Stop()
}

// resolveExecutable returns the symlink-resolved path of the running binary.
func resolveExecutable() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", fmt.Errorf("resolve own executable path: %w", err)
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	return exe, nil
}
