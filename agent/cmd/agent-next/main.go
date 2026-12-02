// Command agent-next runs the RFE agent daemon and its admin commands.
//
//	agent-next [serve] [-addr A] [-name N] [-data D] [-roots R] [-read-only]
//	agent-next import [--check] [-data D]
//	agent-next pair [-json] [-ttl T] [-data D] [--offline [-addr A]]
//	agent-next pair requests | accept [id] | reject [id] [-data D] [--offline]
//	agent-next info [-json] [-data D]
//	agent-next devices | audit [-n N] [-data D] [--offline]
//	agent-next revoke|remove <id> [-data D] [--offline]
//	agent-next allow <id> <list|none>, readonly <id> on|off, apps <id> on|off on|off, jail <id> <path> [-data D] [--offline]
//
// serve (the default) runs the daemon; import moves the old database into the new one (--check only reports); pair prints a pairing code.
// The other commands run through the daemon's local socket, print JSON and report errors on stderr; with no daemon they fail and name --offline.
// --offline takes the data-dir lock (exit 76 while it is held) and reads or writes the database itself, audited as offline:<user id>.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"slices"
	"strings"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
	"github.com/ZaidQamhieh/rfe/agent/internal/launcher"
	"github.com/ZaidQamhieh/rfe/agent/internal/localclient"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/daemon"
)

// version is the agent version; the release build sets it with -ldflags "-X main.version=...".
var version = "1.0.0"

// Subcommand words, flag names and exit codes.
const (
	cmdServe      = "serve"
	cmdImport     = "import"
	cmdPair       = "pair"
	cmdInfo       = "info"
	cmdDevices    = "devices"
	cmdRevoke     = "revoke"
	cmdRemove     = "remove"
	cmdAllow      = "allow"
	cmdReadOnly   = "readonly"
	cmdApps       = "apps"
	cmdAppsPolicy = "apps-policy"
	cmdJail       = "jail"
	cmdAudit      = "audit"

	// Words after `pair`.
	pairRequests = "requests"
	pairAccept   = "accept"
	pairReject   = "reject"

	flagAddr     = "addr"
	flagName     = "name"
	flagData     = "data"
	flagOffline  = "offline"
	flagReadOnly = "read-only"
	flagRoots    = "roots"
	flagCheck    = "check"
	flagJSON     = "json"
	flagTTL      = "ttl"
	flagCount    = "n"

	// Words of the on/off arguments and the audit page size.
	wordOn  = "on"
	wordOff = "off"
	wordSet = "set"
	// maxAppsPolicyWords bounds the ids given to apps-policy set on|off.
	maxAppsPolicyWords = 1000
	defaultAuditCount  = 50

	// What an admin command prints when it succeeded and has nothing to list.
	msgRevoked  = "Revoked."
	msgRemoved  = "Removed."
	msgSaved    = "Saved."
	msgApproved = "Approved. The phone finishes pairing within a couple of seconds."
	msgRejected = "Rejected."

	exitOK    = 0
	exitFail  = 1
	exitUsage = 2

	// msgDataLocked is what a command prints when another process holds the data directory lock; its exit code is the data-locked status.
	msgDataLocked = "agent is starting or busy, retry"

	// msgDaemonBusy is what an online command says when the socket is absent while the data directory lock is held.
	msgDaemonBusy = "the agent is starting or its local socket is not up; retry in a moment"

	// msgDaemonDown is what an online command says when no agent answers on the local socket.
	msgDaemonDown = "the agent is not running; start it, or add --offline to use the database directly (only while it is stopped)"
	// msgNoLocalClient is what an online command says on a platform without the local socket client.
	msgNoLocalClient = "online commands are not available on this platform yet; add --offline"
	// usageOffline is the help text of the --offline flag.
	usageOffline = "break-glass: use the database directly under the data directory lock (agent stopped); audited as offline:<user id>"

	rootSeparator = ","
)

// main runs the command line and exits with its status.
func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }

// command is one subcommand: its word and the function that runs it.
type command struct {
	name string
	run  func(args []string, stdout, stderr io.Writer) error
}

// commands lists every subcommand, in the order the usage message names them.
var commands = []command{
	{cmdServe, func(args []string, _, stderr io.Writer) error { return runServe(args, stderr) }},
	{cmdImport, runImport},
	{cmdPair, runPair},
	{cmdInfo, runInfo},
	{cmdDevices, runDevices},
	{cmdRevoke, runRevoke},
	{cmdRemove, runRemove},
	{cmdAllow, runAllow},
	{cmdReadOnly, runReadOnly},
	{cmdApps, runApps},
	{cmdAppsPolicy, runAppsPolicy},
	{cmdJail, runJail},
	{cmdAudit, runAudit},
	{cmdInstall, runInstall},
	{cmdUninstall, runUninstall},
	{cmdStart, runStart},
	{cmdStop, runStop},
	{"adduser", plainCommand(cmdAddUser)},
	{"update", plainCommand(cmdUpdate)},
	{"backup", plainCommand(cmdBackup)},
	{"restore", plainCommand(cmdRestore)},
	{"selfcheck", plainCommand(cmdSelfcheck)},
	{"status", plainCommand(cmdStatus)},
	{"downgrade", plainCommand(cmdDowngrade)},
	{"schema-info", plainCommand(cmdSchemaInfo)},
	{"rollback-data", plainCommand(cmdRollbackData)},
}

// run dispatches to a subcommand: the first argument when it names one, else serve.
func run(args []string, stdout, stderr io.Writer) int {
	cmd := cmdServe
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cmd, args = args[0], args[1:]
	}
	i := slices.IndexFunc(commands, func(c command) bool { return c.name == cmd })
	if i < 0 {
		names := make([]string, len(commands))
		for j, c := range commands {
			names[j] = c.name
		}
		fmt.Fprintf(stderr, "unknown command %q (use one of: %s)\n", cmd, strings.Join(names, ", "))
		return exitUsage
	}
	err := commands[i].run(args, stdout, stderr)
	switch {
	case err == nil:
		return exitOK
	case errors.Is(err, flag.ErrHelp):
		return exitOK
	case errors.Is(err, errUsage):
		return exitUsage
	case errors.Is(err, datalock.ErrLocked):
		fmt.Fprintf(stderr, "%s (%v)\n", msgDataLocked, err)
		return launcher.ExitDataLocked
	case errors.Is(err, localclient.ErrDaemonBusy):
		// The socket is absent while the lock is held. Nothing was opened or written.
		fmt.Fprintln(stderr, msgDaemonBusy)
		return launcher.ExitDataLocked
	case errors.Is(err, localclient.ErrDaemonDown):
		fmt.Fprintln(stderr, "error:", msgDaemonDown)
		return exitFail
	case errors.Is(err, localclient.ErrUnsupported):
		fmt.Fprintln(stderr, "error:", msgNoLocalClient)
		return exitFail
	}
	fmt.Fprintln(stderr, "error:", err)
	if errors.Is(err, daemon.ErrBadArgument) {
		return exitUsage
	}
	return exitFail
}

// errUsage marks an error already explained on stderr as a command-line mistake.
var errUsage = errors.New("usage")

// newFlags makes a flag set that reports to stderr and returns its errors.
func newFlags(name string, stderr io.Writer) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(stderr)
	return fs
}

// parse parses args and refuses leftover words.
func parse(fs *flag.FlagSet, args []string, stderr io.Writer) error {
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return err
		}
		return errUsage
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(stderr, "unexpected argument %q\n", fs.Arg(0))
		return errUsage
	}
	return nil
}

// splitRoots splits the comma-separated -roots value, dropping empty items.
func splitRoots(s string) []string {
	var out []string
	for _, r := range strings.Split(s, rootSeparator) {
		if r = strings.TrimSpace(r); r != "" {
			out = append(out, r)
		}
	}
	return out
}

// runServe parses the daemon flags and runs the daemon until it is stopped.
func runServe(args []string, stderr io.Writer) error {
	fs := newFlags(cmdServe, stderr)
	addr := fs.String(flagAddr, daemon.DefaultAddr, "listen address (host:port)")
	name := fs.String(flagName, daemon.DefaultName(), "agent display name shown to the phone")
	dataDir := fs.String(flagData, daemon.DefaultDataDir(), "directory for certificates, database and state (precedence: -data > $"+daemon.EnvDataDir+" > ~/.rfe)")
	readOnly := fs.Bool(flagReadOnly, false, "reject all write operations (seeds a new database)")
	roots := fs.String(flagRoots, "", "comma-separated allowed folders for a new database (default: the RFE Files folder; explicitly empty = allow all)")
	if err := parse(fs, args, stderr); err != nil {
		return err
	}
	rootsExplicit := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == flagRoots {
			rootsExplicit = true
		}
	})
	return daemon.Run(daemon.Options{
		Addr: *addr, Name: *name, DataDir: *dataDir, Roots: splitRoots(*roots), RootsExplicit: rootsExplicit,
		ReadOnly: *readOnly, Version: version, Logf: log.Printf,
		BeforeOpen: beforeOpen, Started: startHostServices,
	})
}

// runImport imports (or with --check only reports on) the old database.
func runImport(args []string, stdout, stderr io.Writer) error {
	fs := newFlags(cmdImport, stderr)
	dataDir := fs.String(flagData, daemon.DefaultDataDir(), "data directory holding the old agent.db")
	check := fs.Bool(flagCheck, false, "only report what would be imported; write nothing")
	if err := parse(fs, args, stderr); err != nil {
		return err
	}
	return daemon.RunImport(*dataDir, *check, stdout)
}

// runPair prints a one-time pairing code, or with requests, accept or reject
// handles the phones waiting for the owner's approval.
func runPair(args []string, stdout, stderr io.Writer) error {
	if len(args) > 0 {
		switch args[0] {
		case pairRequests:
			return runAdmin(cmdPair+" "+pairRequests, args[1:], 0, 0, stderr, jsonFlag, func(a daemon.AdminOps, _ []string) error {
				return a.PairRequests(stdout)
			})
		case pairAccept:
			return runDecide(args[1:], true, stdout, stderr)
		case pairReject:
			return runDecide(args[1:], false, stdout, stderr)
		}
	}
	fs := newFlags(cmdPair, stderr)
	dataDir := fs.String(flagData, daemon.DefaultDataDir(), "data directory")
	addr := fs.String(flagAddr, daemon.DefaultAddr, "listen address the phone will dial (put in the QR)")
	ttl := fs.Duration(flagTTL, 0, "how long the code stays valid (default: the agent's own default)")
	asJSON := fs.Bool(flagJSON, false, "print one JSON object (code, lifetime, QR payload) instead of text and a QR")
	offline := fs.Bool(flagOffline, false, usageOffline)
	if err := parse(fs, args, stderr); err != nil {
		return err
	}
	hold, stop := pairHold(stdout, *asJSON)
	defer stop()
	if *offline {
		return daemon.RunPair(*dataDir, daemon.PairOptions{Addr: *addr, TTL: *ttl, JSON: *asJSON, Hold: hold, RefuseLive: true}, stdout)
	}
	addrGiven := false
	fs.Visit(func(f *flag.Flag) { addrGiven = addrGiven || f.Name == flagAddr })
	if addrGiven {
		fmt.Fprintf(stderr, "-%s only works with --%s: the running agent chooses the address in the QR\n", flagAddr, flagOffline)
		return errUsage
	}
	return daemon.RunPairOnline(*dataDir, daemon.OnlinePairOptions{TTL: *ttl, JSON: *asJSON, Hold: hold}, stdout)
}

// parseArgs parses flags and positional words in any order and checks how many
// words there are (min to max); a mistake is explained on stderr as a usage error.
func parseArgs(fs *flag.FlagSet, args []string, minWords, maxWords int, stderr io.Writer) ([]string, error) {
	var words []string
	for {
		if err := fs.Parse(args); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				return nil, err
			}
			return nil, errUsage
		}
		if fs.NArg() == 0 {
			break
		}
		words, args = append(words, fs.Arg(0)), fs.Args()[1:]
	}
	if len(words) < minWords || len(words) > maxWords {
		fmt.Fprintf(stderr, "%s: expected %d to %d arguments, got %d\n", fs.Name(), minWords, maxWords, len(words))
		return nil, errUsage
	}
	return words, nil
}

// jsonFlag declares a -json flag on an admin command that always prints JSON.
func jsonFlag(fs *flag.FlagSet) {
	fs.Bool(flagJSON, true, "accepted for the desktop app: the output is always JSON")
}

// runAdmin runs act with the positional words (minWords to maxWords) on the agent of the -data directory, through its daemon
// or, with --offline, on the database itself under the data-dir lock.
func runAdmin(name string, args []string, minWords, maxWords int, stderr io.Writer, declare func(*flag.FlagSet), act func(a daemon.AdminOps, words []string) error) (err error) {
	fs := newFlags(name, stderr)
	dataDir := fs.String(flagData, daemon.DefaultDataDir(), "data directory")
	offline := fs.Bool(flagOffline, false, usageOffline)
	if declare != nil {
		declare(fs)
	}
	words, err := parseArgs(fs, args, minWords, maxWords, stderr)
	if err != nil {
		return err
	}
	var a daemon.AdminOps = daemon.OpenOnline(*dataDir)
	if *offline {
		adm, err := daemon.OpenAdminOffline(*dataDir)
		if err != nil {
			return err
		}
		a = adm
	}
	// Reports an offline write whose audit row failed.
	defer func() { err = errors.Join(err, a.Close()) }()
	return act(a, words)
}

// parseOnOff reads an "on" or "off" argument.
func parseOnOff(word string, stderr io.Writer) (bool, error) {
	switch word {
	case wordOn:
		return true, nil
	case wordOff:
		return false, nil
	}
	fmt.Fprintf(stderr, "expected %s or %s, got %q\n", wordOn, wordOff, word)
	return false, errUsage
}

// runInfo prints where the agent keeps its data and its version; it touches no file.
func runInfo(args []string, stdout, stderr io.Writer) error {
	fs := newFlags(cmdInfo, stderr)
	dataDir := fs.String(flagData, daemon.DefaultDataDir(), "data directory")
	asJSON := fs.Bool(flagJSON, false, "print one JSON object")
	if err := parse(fs, args, stderr); err != nil {
		return err
	}
	return daemon.RunInfo(*dataDir, version, *asJSON, stdout)
}

// runDevices prints the paired devices as JSON.
func runDevices(args []string, stdout, stderr io.Writer) error {
	return runAdmin(cmdDevices, args, 0, 0, stderr, jsonFlag, func(a daemon.AdminOps, _ []string) error { return a.Devices(stdout) })
}

// runAudit prints the newest audit entries as JSON.
func runAudit(args []string, stdout, stderr io.Writer) error {
	n := defaultAuditCount
	declare := func(fs *flag.FlagSet) {
		jsonFlag(fs)
		fs.IntVar(&n, flagCount, defaultAuditCount, "number of entries")
	}
	return runAdmin(cmdAudit, args, 0, 0, stderr, declare, func(a daemon.AdminOps, _ []string) error { return a.Audit(stdout, n) })
}

// runRevoke stops a device's token from working.
func runRevoke(args []string, stdout, stderr io.Writer) error {
	return runAdmin(cmdRevoke, args, 1, 1, stderr, nil, func(a daemon.AdminOps, w []string) error {
		return done(stdout, msgRevoked, a.Revoke(w[0]))
	})
}

// runRemove deletes a device.
func runRemove(args []string, stdout, stderr io.Writer) error {
	return runAdmin(cmdRemove, args, 1, 1, stderr, nil, func(a daemon.AdminOps, w []string) error {
		return done(stdout, msgRemoved, a.Remove(w[0]))
	})
}

// runAllow sets the file permissions of a device to the listed ones.
func runAllow(args []string, stdout, stderr io.Writer) error {
	return runAdmin(cmdAllow, args, 2, 2, stderr, nil, func(a daemon.AdminOps, w []string) error {
		return done(stdout, msgSaved, a.Allow(w[0], w[1]))
	})
}

// runReadOnly turns a device's read-only mode on or off.
func runReadOnly(args []string, stdout, stderr io.Writer) error {
	return runAdmin(cmdReadOnly, args, 2, 2, stderr, nil, func(a daemon.AdminOps, w []string) error {
		on, err := parseOnOff(w[1], stderr)
		if err != nil {
			return err
		}
		return done(stdout, msgSaved, a.ReadOnly(w[0], on))
	})
}

// runApps sets whether a device may see and whether it may launch the host's apps.
func runApps(args []string, stdout, stderr io.Writer) error {
	return runAdmin(cmdApps, args, 3, 3, stderr, nil, func(a daemon.AdminOps, w []string) error {
		view, err := parseOnOff(w[1], stderr)
		if err != nil {
			return err
		}
		launch, err := parseOnOff(w[2], stderr)
		if err != nil {
			return err
		}
		return done(stdout, msgSaved, a.Apps(w[0], view, launch))
	})
}

// runAppsPolicy prints the allowlist of apps other devices may use as JSON, or with set on|off [id ...] stores it.
func runAppsPolicy(args []string, stdout, stderr io.Writer) error {
	return runAdmin(cmdAppsPolicy, args, 0, maxAppsPolicyWords, stderr, nil, func(a daemon.AdminOps, w []string) error {
		if len(w) == 0 {
			return a.AppsPolicy(context.Background(), stdout)
		}
		if w[0] != wordSet || len(w) < 2 {
			fmt.Fprintf(stderr, "usage: %s [%s on|off [id ...]]\n", cmdAppsPolicy, wordSet)
			return errUsage
		}
		on, err := parseOnOff(w[1], stderr)
		if err != nil {
			return err
		}
		return done(stdout, msgSaved, a.SetAppsPolicy(on, w[2:]))
	})
}

// runJail confines a device to a folder; an empty path lifts the limit.
func runJail(args []string, stdout, stderr io.Writer) error {
	return runAdmin(cmdJail, args, 2, 2, stderr, nil, func(a daemon.AdminOps, w []string) error {
		return done(stdout, msgSaved, a.Jail(w[0], w[1]))
	})
}

// runDecide approves or rejects a waiting pairing request.
func runDecide(args []string, approve bool, stdout, stderr io.Writer) error {
	name, msg := cmdPair+" "+pairReject, msgRejected
	if approve {
		name, msg = cmdPair+" "+pairAccept, msgApproved
	}
	return runAdmin(name, args, 0, 1, stderr, nil, func(a daemon.AdminOps, w []string) error {
		id := ""
		if len(w) > 0 {
			id = w[0]
		}
		return done(stdout, msg, a.Decide(id, approve))
	})
}

// done prints msg when err is nil, and returns err otherwise.
func done(stdout io.Writer, msg string, err error) error {
	if err != nil {
		return err
	}
	_, werr := fmt.Fprintln(stdout, msg)
	return werr
}
