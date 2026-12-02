//go:build linux

package svc

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// LinuxUnitName is the systemd user unit name the agent is installed under.
const LinuxUnitName = "rfe.service"

func Install(execPath string) error {
	unitExec, err := systemdExecArg(execPath)
	if err != nil {
		return err
	}
	unitDir, err := UserSystemdUnitDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(unitDir, 0o755); err != nil {
		return fmt.Errorf("create unit dir: %w", err)
	}

	unitPath := filepath.Join(unitDir, LinuxUnitName)
	unit := fmt.Sprintf(`[Unit]
Description=RFE agent

[Service]
ExecStart=%s
Restart=on-failure

[Install]
WantedBy=default.target
`, unitExec)
	if err := os.WriteFile(unitPath, []byte(unit), 0o644); err != nil {
		return fmt.Errorf("write unit file: %w", err)
	}

	if err := runSystemctl("daemon-reload"); err != nil {
		return fmt.Errorf("systemctl daemon-reload: %w", err)
	}
	if err := runSystemctl("enable", "--now", LinuxUnitName); err != nil {
		return fmt.Errorf("systemctl enable --now: %w", err)
	}
	// Restart the unit too: enable --now leaves an already running unit alone, so it would keep the old binary.
	if err := runSystemctl("restart", LinuxUnitName); err != nil {
		return fmt.Errorf("systemctl restart: %w", err)
	}

	fmt.Printf("Installed and started %s (unit: %s)\n", LinuxUnitName, unitPath)
	return nil
}

func Start() error {
	unitPath, err := linuxUnitPath()
	if err != nil {
		return err
	}
	if _, err := os.Stat(unitPath); err != nil {
		if os.IsNotExist(err) {
			return fmt.Errorf("agent is not installed; run `rfe install` first")
		}
		return fmt.Errorf("check user service: %w", err)
	}
	if err := runSystemctl("start", LinuxUnitName); err != nil {
		return fmt.Errorf("start user service: %w", err)
	}
	fmt.Printf("Started %s\n", LinuxUnitName)
	return nil
}

func Stop() error {
	unitPath, err := linuxUnitPath()
	if err != nil {
		return err
	}
	if _, err := os.Stat(unitPath); err != nil {
		if os.IsNotExist(err) {
			return fmt.Errorf("agent is not installed; run `rfe install` first")
		}
		return fmt.Errorf("check user service: %w", err)
	}
	if err := runSystemctl("stop", LinuxUnitName); err != nil {
		return fmt.Errorf("stop user service: %w", err)
	}
	fmt.Printf("Stopped %s; it remains enabled for the next login\n", LinuxUnitName)
	return nil
}

func Status() (string, error) {
	unitPath, err := linuxUnitPath()
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(unitPath); err != nil {
		if os.IsNotExist(err) {
			return "not installed", nil
		}
		return "", fmt.Errorf("check user service file: %w", err)
	}
	active := SystemctlOutput("is-active", LinuxUnitName)
	enabled := SystemctlOutput("is-enabled", LinuxUnitName)
	return fmt.Sprintf("installed; %s; %s", strings.TrimSpace(enabled), strings.TrimSpace(active)), nil
}

func SystemctlOutput(args ...string) string {
	cmd := exec.Command("systemctl", append([]string{"--user"}, args...)...)
	out, err := cmd.CombinedOutput()
	status := strings.TrimSpace(string(out))
	if status == "" && err != nil {
		return "unavailable (systemd --user did not respond)"
	}
	if status == "" {
		return "unknown"
	}
	return status
}

func Uninstall() error {
	// Disable and stop the unit even if it was already gone, so a half-installed state is cleaned up.
	if err := runSystemctl("disable", "--now", LinuxUnitName); err != nil {
		// A unit that was never loaded is ignored; a running agent that cannot be stopped is an error.
		// "unavailable" means systemd did not answer, so the agent may still be running.
		if state := strings.TrimSpace(SystemctlOutput("is-active", LinuxUnitName)); state == "active" || strings.HasPrefix(state, "unavailable") {
			return fmt.Errorf("could not stop the running agent (is systemd --user reachable?): %w", err)
		}
	}

	unitDir, err := UserSystemdUnitDir()
	if err != nil {
		return err
	}
	unitPath := filepath.Join(unitDir, LinuxUnitName)
	if err := os.Remove(unitPath); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("remove unit file: %w", err)
	}
	if err := runSystemctl("daemon-reload"); err != nil {
		fmt.Fprintf(os.Stderr, "warning: systemctl daemon-reload failed: %v\n", err)
	}

	fmt.Printf("Stopped and removed %s\n", LinuxUnitName)
	return nil
}

func runSystemctl(args ...string) error {
	cmd := exec.Command("systemctl", append([]string{"--user"}, args...)...)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

func linuxUnitPath() (string, error) {
	dir, err := UserSystemdUnitDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, LinuxUnitName), nil
}

func systemdExecArg(value string) (string, error) {
	if strings.ContainsAny(value, "\r\n") {
		return "", fmt.Errorf("agent executable path contains a line break and cannot be installed")
	}
	escaped := strings.NewReplacer("\\", "\\\\", `"`, `\"`, "%", "%%", "$", "$$").Replace(value)
	return `"` + escaped + `"`, nil
}

func UserSystemdUnitDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve home dir: %w", err)
	}
	return filepath.Join(home, ".config", "systemd", "user"), nil
}
