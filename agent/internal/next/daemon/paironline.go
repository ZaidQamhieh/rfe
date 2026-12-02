package daemon

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/localclient"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/pairing"
)

// OnlinePairOptions holds the settings for pairing through the running daemon.
type OnlinePairOptions struct {
	TTL  time.Duration // how long the code stays valid; zero means the agent's own default
	JSON bool          // print one JSON object (code, lifetime, QR payload) instead of text and a QR

	// Hold, when set, keeps the QR open until Ctrl-C or the code's expiry, then closes it.
	// When nil, the command returns after printing and the QR stays live until its lifetime ends.
	Hold context.Context
}

// closeQRTimeout bounds the request that closes the QR.
const closeQRTimeout = 10 * time.Second

// msgPairHoldOnline is printed while the QR is held open.
const msgPairHoldOnline = "keep this open while pairing; the QR closes when you press Ctrl-C or it expires"

// generated is the part of the pairing-generate answer that is printed, without the QR picture.
type generated struct {
	PairingCode      string            `json:"pairingCode"`
	ExpiresInSeconds int64             `json:"expiresInSeconds"`
	QRPayload        pairing.QRPayload `json:"qrPayload"`
}

// RunPairOnline asks the running daemon for a pairing QR over its local socket and prints it.
// With Hold set it waits for Ctrl-C or the code's expiry and then closes the QR; otherwise it returns at once.
func RunPairOnline(dataDir string, opts OnlinePairOptions, out io.Writer) error {
	if opts.TTL < 0 {
		return fmt.Errorf("%w: the lifetime must not be negative", ErrBadArgument)
	}
	c := localclient.New(dataDir)
	defer c.Close()
	body := struct {
		TTLSeconds int64 `json:"ttlSeconds,omitempty"`
	}{TTLSeconds: int64((opts.TTL + time.Second - 1) / time.Second)}
	var g generated
	if err := c.Do(context.Background(), http.MethodPost, apiPath("pairing", "generate"), body, &g); err != nil {
		if mayHaveMinted(err) {
			return errors.Join(err, closeQR(c))
		}
		return err
	}
	// From here a QR is live on the daemon.
	if err := printGenerated(out, opts, g); err != nil {
		return errors.Join(err, closeQR(c))
	}
	if opts.Hold == nil {
		return nil
	}
	fmt.Fprintln(out, msgPairHoldOnline)
	select {
	case <-opts.Hold.Done():
	case <-time.After(time.Duration(g.ExpiresInSeconds) * time.Second):
	}
	return closeQR(c)
}

// printGenerated writes the minted code as one JSON object or as text with the QR.
func printGenerated(out io.Writer, opts OnlinePairOptions, g generated) error {
	if opts.JSON {
		return writeJSON(out, pairJSON{PairingCode: g.PairingCode, ExpiresInSeconds: g.ExpiresInSeconds, QRPayload: g.QRPayload})
	}
	writePairText(out, "device", pairing.MintedCode{Code: g.PairingCode, ExpiresInSeconds: g.ExpiresInSeconds, QR: g.QRPayload})
	return nil
}

// mayHaveMinted reports whether a failed generate request may still have created a QR.
// A lost or unreadable answer may have; an error status, a missing daemon or an unsupported platform did not.
func mayHaveMinted(err error) bool {
	var apiErr *localclient.APIError
	switch {
	case errors.As(err, &apiErr), errors.Is(err, localclient.ErrDaemonDown), errors.Is(err, localclient.ErrDaemonBusy),
		errors.Is(err, localclient.ErrUnsupported):
		return false
	}
	return true
}

// closeQR ends the daemon's live QR (DELETE /pairing/qr, which succeeds when none is live), within closeQRTimeout.
func closeQR(c *localclient.Client) error {
	ctx, cancel := context.WithTimeout(context.Background(), closeQRTimeout)
	defer cancel()
	if err := c.Do(ctx, http.MethodDelete, apiPath("pairing", "qr"), nil, nil); err != nil {
		return fmt.Errorf("closing the pairing QR: %w", err)
	}
	return nil
}
