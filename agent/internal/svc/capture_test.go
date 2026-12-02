package svc

import (
	"io"
	"os"
	"testing"
)

// captureStdout runs fn with os.Stdout redirected to a file and returns what it printed.
func captureStdout(t *testing.T, fn func() error) (string, error) {
	t.Helper()
	out, err := os.CreateTemp(t.TempDir(), "stdout-*")
	if err != nil {
		t.Fatal(err)
	}
	old := os.Stdout
	os.Stdout = out
	callErr := fn()
	os.Stdout = old
	if _, err := out.Seek(0, io.SeekStart); err != nil {
		t.Fatal(err)
	}
	data, readErr := io.ReadAll(out)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
	return string(data), callErr
}
