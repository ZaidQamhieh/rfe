package svc

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

// LauncherRootName is the name of the per-user folder under the home directory that holds the supervised install.
const LauncherRootName = ".rfe-app"

// AdoptLauncher builds a launcher-supervised install of the running agent from srcDir and returns the launcher path.
// It never touches the data folder or starts anything.
func AdoptLauncher(srcDir, root, ver string) (string, error) {
	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	src := filepath.Join(srcDir, "rfe-launcher"+ext)
	if _, err := os.Stat(src); err != nil {
		return "", fmt.Errorf("rfe-launcher not found next to the agent (%s): install from a release archive", srcDir)
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		return "", err
	}
	dst := filepath.Join(root, "rfe-launcher"+ext)
	if err := copyExecutable(src, dst); err != nil {
		return "", err
	}
	if _, err := os.Stat(filepath.Join(root, "versions", ver)); err != nil {
		out, err := exec.Command(dst, "bundle", "-version", ver, srcDir, root).CombinedOutput()
		if err != nil {
			return "", fmt.Errorf("build bundle: %w: %s", err, out)
		}
	}
	return dst, nil
}

// copyExecutable copies src over dst through a temp file and a rename.
func copyExecutable(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".rfe-launcher-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := io.Copy(tmp, in); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o755); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), dst)
}
