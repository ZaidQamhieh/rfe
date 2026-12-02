package daemon

import (
	"errors"
	"net"
	"net/http"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/localapi"
)

// localCloseGrace is how long a running local request may finish before its connection is ended.
const localCloseGrace = 2 * time.Second

// StartLocal serves the HTTP handler on the data directory's local socket as plain HTTP/1.1.
// It returns the listener, whose Path is the socket file, or an error on a platform without a local transport.
func (d *Daemon) StartLocal() (*localapi.Listener, error) {
	ln, err := localapi.Listen(localapi.Config{DataDir: d.opts.DataDir, Lock: d.lock, Logf: d.logf})
	if err != nil {
		return nil, err
	}
	srv := &http.Server{
		Addr:              ln.Path(),
		Handler:           d.counted(d.handler), // the one handler chain; the guard sees the peer through ConnContext
		ConnContext:       localapi.ConnContext,
		ReadHeaderTimeout: readHeaderTimeout,
		ReadTimeout:       transferTimeout,
		WriteTimeout:      transferTimeout,
		IdleTimeout:       idleTimeout,
	}
	d.mu.Lock()
	d.servers = append(d.servers, srv)
	d.local, d.localSrv = ln, srv
	d.mu.Unlock()
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) && !errors.Is(err, net.ErrClosed) {
			d.logf("local API stopped: %v", err)
		}
	}()
	return ln, nil
}
