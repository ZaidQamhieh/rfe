package main

import (
	"context"
	"io"
	"os"
	"os/signal"
	"syscall"
)

// pairHold returns a context that ends on an interrupt or termination signal.
// It returns nil when asJSON is set or the output is not a terminal.
func pairHold(out io.Writer, asJSON bool) (context.Context, context.CancelFunc) {
	if asJSON {
		return nil, func() {}
	}
	f, ok := out.(*os.File)
	if !ok {
		return nil, func() {}
	}
	if fi, err := f.Stat(); err != nil || fi.Mode()&os.ModeCharDevice == 0 {
		return nil, func() {}
	}
	return signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
}
