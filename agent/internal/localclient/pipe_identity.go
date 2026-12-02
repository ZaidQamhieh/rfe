package localclient

import "errors"

// Decides whether the process serving the pipe runs as the same user as this command, from the two SIDs given.
// It makes no Windows calls.

// ErrServerOtherUser is returned when the process serving the pipe is not this user's, or its user cannot be read.
// Nothing is sent to that process.
var ErrServerOtherUser = errors.New("the local pipe is served by a different user, or by a process that could not be identified; nothing was sent")

// checkServerSID returns nil only when serverSID and ownSID are the same non-empty SID text. An empty value on either
// side is refused. SID text is canonical (as printed by the Windows API), so the comparison is exact.
func checkServerSID(serverSID, ownSID string) error {
	if serverSID == "" || ownSID == "" || serverSID != ownSID {
		return ErrServerOtherUser
	}
	return nil
}
