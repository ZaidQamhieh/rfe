// Package localclient is a client for the agent's local socket. It speaks HTTP/1.1 over the socket, where the agent
// knows the caller as its operating-system user, so no token is sent.
//
// A failure to reach the daemon is ErrDaemonDown (nothing is listening) or ErrDaemonBusy (nothing is listening and the
// data directory lock is held).
package localclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
)

// Size and time limits of one call.
const (
	dialTimeout       = 5 * time.Second
	requestTimeout    = 60 * time.Second
	maxResponseBytes  = 16 << 20
	maxErrorBodyBytes = 64 << 10
	contentTypeJSON   = "application/json"

	// baseURL is the URL prefix of every request; only the path is used.
	baseURL = "http://agent"
)

var (
	// ErrDaemonDown means nothing answers on the data directory's local socket: the agent is not running.
	ErrDaemonDown = errors.New("the agent is not running")
	// ErrDaemonBusy means the socket is absent while the data directory lock is held; retry later.
	ErrDaemonBusy = errors.New("the agent is starting or its local socket is not up; retry in a moment")
	// ErrUnsupported means this platform has no local socket client yet.
	ErrUnsupported = errors.New("the local socket client is not available on this platform")
	// ErrResponseTooLarge means the daemon's answer was longer than the client reads.
	ErrResponseTooLarge = errors.New("the agent's answer is too large")
)

// APIError is an error answer of the daemon: its status and the contract's code and message.
type APIError struct {
	Status  int
	Code    string
	Message string
}

// Error returns the daemon's own message (or the status text when it sent none).
func (e *APIError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("the agent answered %d %s", e.Status, http.StatusText(e.Status))
}

// errorBody is the JSON body of an error answer.
type errorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Client calls the daemon of one data directory. It is safe for concurrent use; Close it when done.
type Client struct {
	dataDir string
	http    *http.Client
}

// New returns a client for the daemon that serves dataDir. Nothing is dialled until the first call.
func New(dataDir string) *Client {
	tr := &http.Transport{
		DialContext:       func(ctx context.Context, _, _ string) (net.Conn, error) { return dial(ctx, dataDir) },
		DisableKeepAlives: true,
	}
	return &Client{dataDir: dataDir, http: &http.Client{
		Transport:     tr,
		Timeout:       requestTimeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// Close releases the client's idle connections.
func (c *Client) Close() { c.http.CloseIdleConnections() }

// Do sends one request: in, when not nil, is encoded as the JSON body, and a success answer with a body is decoded
// into out, when not nil. Error answers and a missing socket are returned as errors.
func (c *Client) Do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return fmt.Errorf("encoding the request: %w", err)
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, baseURL+path, body)
	if err != nil {
		return err
	}
	if in != nil {
		req.Header.Set("Content-Type", contentTypeJSON)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return c.classify(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= http.StatusBadRequest {
		return decodeAPIError(resp)
	}
	if out == nil || resp.StatusCode == http.StatusNoContent {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxResponseBytes))
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return fmt.Errorf("reading the agent's answer: %w", err)
	}
	if len(raw) > maxResponseBytes {
		return ErrResponseTooLarge
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("the agent's answer is not what was expected: %w", err)
	}
	return nil
}

// lockHeld reports whether the data directory lock is held.
var lockHeld = datalock.Held

// classify returns ErrDaemonDown or ErrDaemonBusy for a failure to reach the socket, and returns any other failure
// unchanged.
func (c *Client) classify(err error) error {
	if errors.Is(err, ErrUnsupported) {
		return ErrUnsupported
	}
	if !socketGone(err) {
		return err
	}
	held, herr := lockHeld(c.dataDir)
	if herr != nil {
		// Whether the agent runs is unknown: say so rather than claim it is down.
		return fmt.Errorf("the agent's socket is absent and the data directory lock cannot be checked: %w", herr)
	}
	if held {
		return ErrDaemonBusy
	}
	return ErrDaemonDown
}

// decodeAPIError reads the error body of a failed answer, or returns only the status when the body is not one.
func decodeAPIError(resp *http.Response) error {
	e := &APIError{Status: resp.StatusCode}
	var b errorBody
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, maxErrorBodyBytes)) // a body that cannot be read leaves the status text
	if json.Unmarshal(raw, &b) == nil {
		e.Code, e.Message = b.Code, b.Message
	}
	return e
}
