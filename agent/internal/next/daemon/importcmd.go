package daemon

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"os"
	osuser "os/user"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/legacyimport"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
	"github.com/skip2/go-qrcode"
)

// ErrNoOldDatabase is returned when the data directory has no old database.
var ErrNoOldDatabase = errors.New("no old agent database (agent.db) in the data directory")

// Messages printed during an import.
const (
	msgCheckHeader  = "Check only: nothing was written. Importing would carry over:"
	msgImportHeader = "Imported into " + legacyimport.NewDBName + ":"
	msgNotImported  = "Left behind on purpose (one-time codes and pending requests):"
	msgDropped      = "Chunk rows dropped because their temporary file is too short: %d"
	msgWarnings     = "Adjusted or dropped:"
	msgOldVersion   = "Old database schema version: %d"
	msgNoProblems   = "No problems found."
	msgImportNext   = "Run `rfe import` to do it."
)

// printCounts writes "name: n" lines sorted by name under a heading, if there are any.
func printCounts(w io.Writer, heading string, counts map[string]int) {
	if len(counts) == 0 {
		return
	}
	fmt.Fprintln(w, heading)
	names := make([]string, 0, len(counts))
	for n := range counts {
		names = append(names, n)
	}
	slices.Sort(names)
	for _, n := range names {
		fmt.Fprintf(w, "  %s: %d\n", n, counts[n])
	}
}

// RunImport imports the old database of dataDir into the new one, or with check only reports what would happen.
// Neither mode modifies the old files.
func RunImport(dataDir string, check bool, out io.Writer) error {
	oldPath := filepath.Join(dataDir, legacyimport.OldDBName)
	if _, err := os.Stat(oldPath); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ErrNoOldDatabase
		}
		return err
	}
	opts := legacyimport.Options{Logf: func(format string, args ...any) {
		fmt.Fprintf(out, "warning: "+format+"\n", args...)
	}}
	var rep *legacyimport.Report
	var err error
	if check {
		rep, err = legacyimport.Check(oldPath, dataDir, opts)
	} else {
		// Takes the data dir lock without waiting before writing the new database.
		lock, lerr := datalock.TryAcquire(dataDir, datalock.Options{})
		if lerr != nil {
			return lerr
		}
		defer lock.Close()
		rep, err = legacyimport.Import(oldPath, filepath.Join(dataDir, legacyimport.NewDBName), dataDir, opts)
	}
	if err != nil {
		return err
	}
	if check {
		fmt.Fprintln(out, msgCheckHeader)
	} else {
		fmt.Fprintln(out, msgImportHeader)
	}
	fmt.Fprintf(out, msgOldVersion+"\n", rep.OldUserVersion)
	printCounts(out, "Rows:", rep.Counts)
	printCounts(out, msgNotImported, rep.NotImported)
	if rep.DroppedChunks > 0 {
		fmt.Fprintf(out, msgDropped+"\n", rep.DroppedChunks)
	}
	if len(rep.Warnings) > 0 {
		fmt.Fprintln(out, msgWarnings)
		for _, w := range rep.Warnings {
			fmt.Fprintln(out, "  "+strings.TrimSpace(w))
		}
	} else {
		fmt.Fprintln(out, msgNoProblems)
	}
	if check {
		fmt.Fprintln(out, msgImportNext)
	}
	return nil
}

// PairOptions holds the settings for minting a pairing code.
type PairOptions struct {
	Addr string        // listen address the phone will dial, put in the QR; default DefaultAddr
	TTL  time.Duration // how long the code stays valid; zero means the pairing service's default
	JSON bool          // print one JSON object (code, lifetime, QR payload) instead of text and a QR

	// Hold, when set, keeps the command running until the hold ends or the code is used, then deletes the code if it is still unspent.
	// The lifetime is capped at the QR maximum. A killed command leaves the code until it expires.
	Hold context.Context

	// RefuseLive makes minting fail with the lock error while another process holds the data dir lock,
	// instead of writing into that process's database.
	RefuseLive bool
}

// pairJSON is the JSON object printed for a minted pairing code, without the picture.
type pairJSON struct {
	PairingCode      string            `json:"pairingCode"`
	ExpiresInSeconds int64             `json:"expiresInSeconds"`
	QRPayload        pairing.QRPayload `json:"qrPayload"`
}

// openLivePairing loads the certificate and opens the database of a data directory a running agent holds.
// It creates nothing; a missing certificate or database is an error.
func openLivePairing(dataDir string) (tls.Certificate, *store.DB, error) {
	path := filepath.Join(dataDir, legacyimport.NewDBName)
	if _, err := os.Stat(path); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return tls.Certificate{}, nil, ErrNoDatabase
		}
		return tls.Certificate{}, nil, err
	}
	cert, err := security.LoadCert(dataDir)
	if err != nil {
		return tls.Certificate{}, nil, fmt.Errorf("certificate: %w", err)
	}
	db, err := store.Open(path)
	if err != nil {
		return tls.Certificate{}, nil, err
	}
	return cert, db, nil
}

// RunPair mints a one-time pairing code and prints it: an owner code while no account exists, else a browse-only code.
// The code lives for opts.TTL and the QR carries the address derived from opts.Addr.
func RunPair(dataDir string, opts PairOptions, out io.Writer) error {
	if opts.TTL < 0 {
		return fmt.Errorf("%w: the lifetime must not be negative", ErrBadArgument)
	}
	if opts.Addr == "" {
		opts.Addr = DefaultAddr
	}
	// Without a running agent, this process creates the identity and migrates the database under the lock.
	// With one, it only writes the pairing code, and a missing identity or database is an error.
	live := false
	lock, lerr := datalock.TryAcquire(dataDir, datalock.Options{CreateDir: true, DirMode: dataDirPerm})
	switch {
	case lerr == nil:
		defer lock.Close()
	case errors.Is(lerr, datalock.ErrLocked):
		if opts.RefuseLive {
			return lerr
		}
		live = true
	default:
		return lerr
	}
	if err := checkImported(dataDir); err != nil {
		return err
	}
	var cert tls.Certificate
	var db *store.DB
	var err error
	if live {
		cert, db, err = openLivePairing(dataDir)
	} else {
		if cert, err = security.LoadOrCreateCert(dataDir); err == nil {
			db, err = store.Open(filepath.Join(dataDir, legacyimport.NewDBName))
		}
	}
	if err != nil {
		return err
	}
	defer db.Close()
	lan, ts := reachableAddresses(opts.Addr)
	svc, err := pairing.New(pairing.Options{Store: db, Fingerprint: security.Fingerprint(cert), Address: lan, TailscaleAddress: ts})
	if err != nil {
		return err
	}
	hasUser, err := db.HasAnyUser()
	if err != nil {
		return err
	}
	if opts.Hold != nil && (opts.TTL <= 0 || opts.TTL > pairing.MaxQRTTL) {
		opts.TTL = pairing.MaxQRTTL
	}
	var code pairing.MintedCode
	kind := "owner"
	if hasUser {
		kind = "device"
		code, err = svc.Mint(opts.TTL)
	} else {
		code, err = svc.MintOwner(opts.TTL)
	}
	if err != nil {
		return err
	}
	if kind == "owner" {
		if u, uerr := osuser.Current(); uerr == nil {
			code.QR.Username = u.Username
		}
	}
	if opts.JSON {
		return writeJSON(out, pairJSON{PairingCode: code.Code, ExpiresInSeconds: code.ExpiresInSeconds, QRPayload: code.QR})
	}
	writePairText(out, kind, code)
	if opts.Hold != nil {
		fmt.Fprintln(out, msgPairHold)
		waitCodeEnd(opts.Hold, svc, code.Code, time.Duration(code.ExpiresInSeconds)*time.Second)
		if _, err := svc.RevokeCode(code.Code); err != nil {
			return fmt.Errorf("closing the pairing code: %w", err)
		}
	}
	return nil
}

// writePairText prints a minted code as text: its kind, the code, its lifetime and the QR payload.
func writePairText(out io.Writer, kind string, code pairing.MintedCode) {
	fmt.Fprintf(out, "pairing code (%s): %s\nexpires in %s\n", kind, code.Code, (time.Duration(code.ExpiresInSeconds) * time.Second).String())
	if q, qerr := qrcode.New(code.QR.JSON(), qrcode.Medium); qerr == nil {
		fmt.Fprintln(out, q.ToSmallString(false))
	}
}

// msgPairHold is printed while the code is held for use or closed.
const msgPairHold = "keep this open while pairing; the code closes when it is used, expires or you press Ctrl-C"

// waitCodeEnd returns when ctx ends, the code's lifetime passes or the code is no longer usable,
// checking once a second.
func waitCodeEnd(ctx context.Context, svc *pairing.Service, code string, life time.Duration) {
	timer := time.NewTimer(life)
	defer timer.Stop()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			return
		case <-tick.C:
			if !svc.CodeLive(code) {
				return
			}
		}
	}
}
