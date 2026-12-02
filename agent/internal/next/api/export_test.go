package api

import "time"

// SetHeartbeatEvery shortens the event stream's heartbeat for a test and returns the function that restores it.
// Set it before the server starts and restore it after the server is closed.
func SetHeartbeatEvery(d time.Duration) (restore func()) {
	old := heartbeatEvery
	heartbeatEvery = d
	return func() { heartbeatEvery = old }
}
