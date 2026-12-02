package main

import (
	"context"
	"log"
	"os"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/backup"
	"github.com/ZaidQamhieh/rfe/agent/internal/launcher"
	"github.com/ZaidQamhieh/rfe/agent/internal/next/daemon"
	"github.com/ZaidQamhieh/rfe/agent/internal/upgrade"
)

// beforeOpen copies the closed database before the migration; a failure is logged, not fatal.
func beforeOpen(dataDir string) {
	if !backupsEnabled(os.Getenv) {
		return
	}
	if err := premigrationSnapshot(dataDir, time.Now); err != nil {
		log.Printf("backup: premigration snapshot: %s", backup.ScrubError(err, dataDir))
	}
}

// startHostServices starts the backup scheduler and, when auto-apply is switched on under the launcher, the automatic hand-over.
// The returned func stops both.
func startHostServices(d *daemon.Daemon) func() {
	db := d.DB()
	stopBackups := func() {}
	if backupsEnabled(os.Getenv) {
		stopBackups = startBackups(d.DataDir(), db, os.Getenv, log.Printf)
	}
	stopAutoApply := func() {}
	if autoApplyEnabled(os.Getenv) {
		if root := os.Getenv(launcher.RootEnv); root == "" {
			log.Printf("auto-apply: %s is set but %s is not; staying off", envAutoApply, launcher.RootEnv)
		} else {
			stopAutoApply = startAutoApply(autoApplyConfig{
				Root: root, DataDir: d.DataDir(), Running: version, Logf: log.Printf,
				Idle:          upgrade.StoreIdle(db),
				StopListening: func(ctx context.Context) error { return d.Shutdown(ctx) },
				Exit: func(code int) {
					stopBackups()
					d.Close()
					os.Exit(code)
				},
			})
		}
	}
	return func() {
		stopAutoApply()
		stopBackups()
	}
}
