package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/ZaidQamhieh/rfe/agent/internal/backup"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/daemon"
	store "github.com/ZaidQamhieh/rfe/agent/internal/next/store"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

// init sets the database file name and the function that opens it for the backup layout.
func init() {
	backup.UseLayout(backup.Layout{DBFile: store.DBFile, Open: func(dir string) (backup.Replayer, error) {
		db, err := store.Open(filepath.Join(dir, store.DBFile))
		if err != nil {
			return nil, err
		}
		return db, nil
	}})
}

// plainCommand wraps f, which writes to the process stdout, into a command that discards its writers.
func plainCommand(f func(args []string) error) func([]string, io.Writer, io.Writer) error {
	return func(args []string, _, _ io.Writer) error { return f(args) }
}

type adminFlags struct {
	*flag.FlagSet
	usage string
}

func newAdminFlags(name, usage string) *adminFlags {
	a := &adminFlags{FlagSet: flag.NewFlagSet(name, flag.ContinueOnError), usage: usage}
	a.SetOutput(os.Stderr)
	a.Usage = func() {
		fmt.Fprintf(a.Output(), "usage: rfe %s\n", a.usage)
		a.PrintDefaults()
	}
	return a
}

// parse parses args and returns the positional arguments, which must number between min and max.
func (a *adminFlags) parse(args []string, min, max int) ([]string, error) {
	pos, err := parseInterspersed(a.FlagSet, args)
	if err != nil {
		return nil, err
	}
	if len(pos) > max {
		a.Usage()
		return nil, fmt.Errorf("unexpected argument %q (usage: rfe %s)", pos[max], a.usage)
	}
	if len(pos) < min {
		a.Usage()
		return nil, fmt.Errorf("missing argument (usage: rfe %s)", a.usage)
	}
	return pos, nil
}

// parseInterspersed parses fs's flags wherever they appear in args and returns the positional arguments in
// order. "--" ends flag parsing; a lone "-" and any argument not starting with "-" is positional.
func parseInterspersed(fs *flag.FlagSet, args []string) ([]string, error) {
	var positional []string
	for i := 0; i < len(args); {
		a := args[i]
		if a == "--" {
			return append(positional, args[i+1:]...), nil
		}
		if len(a) < 2 || a[0] != '-' {
			positional = append(positional, a)
			i++
			continue
		}
		n := 1
		name := strings.TrimLeft(a, "-")
		if !strings.Contains(name, "=") && i+1 < len(args) {
			if f := fs.Lookup(name); f != nil {
				if b, ok := f.Value.(interface{ IsBoolFlag() bool }); !ok || !b.IsBoolFlag() {
					n = 2
				}
			}
		}
		if err := fs.Parse(args[i : i+n]); err != nil {
			return nil, err
		}
		i += n
	}
	return positional, nil
}

// defaultDataDir is the data directory the daemon uses with no -data flag.
func defaultDataDir() string { return daemon.DefaultDataDir() }

// adminDataDir resolves the data dir: the -data flag, else the default.
func adminDataDir(flagVal string) string {
	if flagVal != "" {
		return flagVal
	}
	return defaultDataDir()
}

// requireDataDir fails with a hint when dataDir does not exist, and never creates it.
func requireDataDir(dataDir string) error {
	if _, err := os.Stat(dataDir); err != nil {
		return fmt.Errorf("data dir %q not found (is the agent set up? use -data)", dataDir)
	}
	return nil
}

// openAdminStore opens the database in dataDir for an admin command, creating the TLS identity first when there is no database yet.
func openAdminStore(dataDir string) (*store.DB, error) {
	if err := requireDataDir(dataDir); err != nil {
		return nil, err
	}
	path := filepath.Join(dataDir, store.DBFile)
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		if _, err := security.LoadOrCreateCert(dataDir); err != nil {
			return nil, err
		}
	}
	return store.Open(path)
}
