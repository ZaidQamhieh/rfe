package main

import (
	"fmt"

	"github.com/ZaidQamhieh/rfe/agent/internal/sidecar"
)

// cmdStatus prints one line per sidecar: whether the release manifest beside this binary verifies it.
// -data is accepted for the other admin commands; the sidecars are read from this binary's own folder.
func cmdStatus(args []string) error {
	fs := newAdminFlags("status", "status [-data <dir>]")
	_ = fs.String("data", "", "accepted for compatibility; not used")
	if _, err := fs.parse(args, 0, 0); err != nil {
		return err
	}
	for _, short := range []string{"indexd", "thumbd"} {
		name := sidecar.FileName(short)
		loc, ok, err := sidecar.Locate(short)
		switch {
		case err != nil:
			fmt.Printf("%s: refused (%v)\n", name, err)
		case !ok:
			fmt.Printf("%s: not found\n", name)
		case loc.Verified:
			fmt.Printf("%s: verified\n", name)
		default:
			fmt.Printf("%s: unverified\n", name)
		}
	}
	return nil
}
