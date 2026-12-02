//go:build linux

package main

import (
	"fmt"
	"github.com/ZaidQamhieh/rfe/agent/internal/svc"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const legacyUnitName = "rfe-agent.service"

// retireLegacyService disables and stops rfe-agent.service and removes its user unit file. It returns true when no old daemon can still hold the data folder: no such unit exists, it was stopped, or this process is that unit's process.
func retireLegacyService(daemon bool) (bool, error) {
	if _, err := exec.LookPath("systemctl"); err != nil {
		return true, nil
	}
	if daemon && runningInUnit(legacyUnitName) {
		return true, nil
	}
	userUnit := ""
	if dir, err := svc.UserSystemdUnitDir(); err == nil {
		userUnit = filepath.Join(dir, legacyUnitName)
	}
	active := strings.TrimSpace(svc.SystemctlOutput("is-active", legacyUnitName))
	if strings.HasPrefix(active, "unavailable") {
		// Leaves the folder alone when systemd --user does not answer.
		return !legacyUnitFileExists(userUnit), nil
	}
	enabled := strings.TrimSpace(svc.SystemctlOutput("is-enabled", legacyUnitName))
	if active == "active" || active == "activating" || active == "reloading" || strings.HasPrefix(enabled, "enabled") || enabled == "linked" {
		if out, err := exec.Command("systemctl", "--user", "disable", "--now", legacyUnitName).CombinedOutput(); err != nil {
			return false, fmt.Errorf("systemctl --user disable --now %s: %s: %w", legacyUnitName, strings.TrimSpace(string(out)), err)
		}
		if state := strings.TrimSpace(svc.SystemctlOutput("is-active", legacyUnitName)); state == "active" || state == "deactivating" {
			return false, fmt.Errorf("%s is still %s", legacyUnitName, state)
		}
		fmt.Fprintf(os.Stderr, "stopped and disabled the old %s\n", legacyUnitName)
	}
	if userUnit != "" {
		if err := os.Remove(userUnit); err == nil {
			// Reports a failed reload and carries on, since the unit file is already gone.
			if err := exec.Command("systemctl", "--user", "daemon-reload").Run(); err != nil {
				fmt.Fprintf(os.Stderr, "systemctl --user daemon-reload failed: %v\n", err)
			}
		} else if !os.IsNotExist(err) {
			return true, fmt.Errorf("remove %s: %w", userUnit, err)
		}
	}
	return true, nil
}

func legacyUnitFileExists(userUnit string) bool {
	for _, p := range []string{userUnit, "/usr/lib/systemd/user/" + legacyUnitName, "/etc/systemd/user/" + legacyUnitName} {
		if p == "" {
			continue
		}
		if _, err := os.Stat(p); err == nil {
			return true
		}
	}
	return false
}

// runningInUnit reports whether this process belongs to the given systemd unit (its cgroup path).
func runningInUnit(unit string) bool {
	b, err := os.ReadFile("/proc/self/cgroup")
	return err == nil && strings.Contains(string(b), "/"+unit)
}
