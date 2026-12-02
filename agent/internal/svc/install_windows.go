//go:build windows

package svc

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
)

const scheduledTaskName = "RFE"

// Install registers a per-user scheduled task that runs at logon with limited privileges.
func Install(execPath string) error {
	cmd := exec.Command("schtasks", "/create", "/tn", scheduledTaskName,
		"/tr", `"`+execPath+`"`, "/sc", "onlogon", "/rl", "limited", "/f")
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("schtasks create: %w", err)
	}

	// Start the task now too; a failure to start it does not fail the install.
	runCmd := exec.Command("schtasks", "/run", "/tn", scheduledTaskName)
	runCmd.Stdout = os.Stdout
	runCmd.Stderr = os.Stderr
	if err := runCmd.Run(); err != nil {
		fmt.Printf("Installed scheduled task %q, but couldn't start it now (%v) — it will start at next logon\n", scheduledTaskName, err)
		return nil
	}

	fmt.Printf("Installed and started scheduled task %q (runs at logon)\n", scheduledTaskName)
	return nil
}

func Start() error {
	state, err := TaskState(scheduledTaskName)
	if err != nil {
		return err
	}
	if state == "not installed" {
		return fmt.Errorf("agent is not installed; run `rfe install` first")
	}
	cmd := exec.Command("schtasks", "/run", "/tn", scheduledTaskName)
	if output, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("start scheduled task failed (%s): %w", strings.TrimSpace(string(output)), err)
	}
	fmt.Printf("Started scheduled task %q\n", scheduledTaskName)
	return nil
}

func Stop() error {
	state, err := TaskState(scheduledTaskName)
	if err != nil {
		return err
	}
	if state == "not installed" {
		return fmt.Errorf("agent is not installed; run `rfe install` first")
	}
	if !strings.EqualFold(state, "Running") {
		fmt.Printf("Scheduled task %q is not running (state: %s)\n", scheduledTaskName, state)
		return nil
	}
	cmd := exec.Command("schtasks", "/end", "/tn", scheduledTaskName)
	if output, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("stop scheduled task failed (%s): %w", strings.TrimSpace(string(output)), err)
	}
	fmt.Printf("Stopped scheduled task %q; it remains configured to start at login\n", scheduledTaskName)
	return nil
}

func Status() (string, error) {
	state, err := TaskState(scheduledTaskName)
	if err != nil {
		return "", err
	}
	if state == "not installed" {
		return state, nil
	}
	return "installed; state=" + state, nil
}

func TaskState(name string) (string, error) {
	powershell, err := exec.LookPath("powershell.exe")
	if err != nil {
		return "", fmt.Errorf("find PowerShell to inspect scheduled task: %w", err)
	}
	// Report "not installed" only for a missing task; any other query failure is an error.
	script := "try { $task = Get-ScheduledTask -TaskName '" + name + "' -ErrorAction Stop; [string]$task.State } " +
		"catch { if ($_.CategoryInfo.Category -eq 'ObjectNotFound') { 'not installed' } else { [Console]::Error.WriteLine($_.Exception.Message); exit 1 } }"
	cmd := exec.Command(powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script)
	output, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("query scheduled task failed (%s): %w", strings.TrimSpace(string(output)), err)
	}
	state := strings.TrimSpace(string(output))
	if state == "" {
		return "", fmt.Errorf("query scheduled task returned no state")
	}
	return state, nil
}

func Uninstall() error {
	// Stop a running instance before deleting the task; a failed stop aborts the uninstall.
	state, err := TaskState(scheduledTaskName)
	if err != nil {
		return err
	}
	if state == "not installed" {
		fmt.Printf("Scheduled task %q is not installed\n", scheduledTaskName)
		return nil
	}
	if strings.EqualFold(state, "Running") {
		if output, err := exec.Command("schtasks", "/end", "/tn", scheduledTaskName).CombinedOutput(); err != nil {
			return fmt.Errorf("stop scheduled task failed (%s): %w", strings.TrimSpace(string(output)), err)
		}
	}
	cmd := exec.Command("schtasks", "/delete", "/tn", scheduledTaskName, "/f")
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("schtasks delete: %w", err)
	}

	fmt.Printf("Removed scheduled task %q\n", scheduledTaskName)
	return nil
}
