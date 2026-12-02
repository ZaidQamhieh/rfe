package main

import (
	"fmt"
	"os"
	"strings"

	"golang.org/x/term"

	"github.com/ZaidQamhieh/rfe/agent/internal/datalock"
	"github.com/ZaidQamhieh/rfe/agent/internal/security"
)

// cmdAddUser creates a login account.
func cmdAddUser(args []string) error {
	fs := newAdminFlags("adduser", "adduser <username> [-password <pw>] [-data <dir>]")
	data := fs.String("data", "", "agent data dir")
	passwordFlag := fs.String("password", "", "password (visible in ps and shell history; prefer RFE_PASSWORD, or omit to be prompted)")
	pos, err := fs.parse(args, 1, 1)
	if err != nil {
		return err
	}
	username := pos[0]

	password := *passwordFlag
	if password != "" {
		fmt.Fprintln(os.Stderr, "warning: -password is visible in the process list and shell history; use RFE_PASSWORD or the prompt instead")
	} else {
		password = os.Getenv("RFE_PASSWORD")
	}
	if password == "" {
		fmt.Print("Password: ")
		b, err := term.ReadPassword(int(os.Stdin.Fd()))
		fmt.Println()
		if err != nil {
			return fmt.Errorf("read password: %w", err)
		}
		password = strings.TrimSpace(string(b))
	}
	if len(password) < 8 {
		return fmt.Errorf("password must be at least 8 characters")
	}
	if len(password) > security.MaxPasswordBytes {
		return fmt.Errorf("password must be at most %d bytes", security.MaxPasswordBytes)
	}
	hash, err := security.HashPassword(password)
	if err != nil {
		return fmt.Errorf("hash password: %w", err)
	}
	dir := adminDataDir(*data)
	if err := requireDataDir(dir); err != nil {
		return err
	}
	// Takes the data-dir lock (without waiting) before the identity files or the database are touched.
	lock, err := datalock.TryAcquire(dir, datalock.Options{})
	if err != nil {
		return err
	}
	defer lock.Close()
	db, err := openAdminStore(dir)
	if err != nil {
		return err
	}
	defer db.Close()
	if err := db.CreateUser(username, hash); err != nil {
		return fmt.Errorf("create user %q: %w", username, err)
	}
	fmt.Printf("Account %q created.\n", username)
	return nil
}
