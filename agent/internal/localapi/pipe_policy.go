package localapi

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

// The plain decisions of the Windows named-pipe check, on plain values: which caller is admitted, what the pipe is
// called, and what its access list says. They make no Windows calls, so they build and are tested on every platform.

// integrityMedium is the relative identifier (RID) of the medium mandatory-label SID (SECURITY_MANDATORY_MEDIUM_RID).
// The RIDs run low 0x1000, medium 0x2000, high 0x3000, system 0x4000, so a smaller number is a weaker caller.
const integrityMedium uint32 = 0x2000

// pipeNamePrefix starts every pipe name this agent serves; the full name adds the user's SID and a data directory
// digest.
const pipeNamePrefix = `\\.\pipe\rfe-local-`

// Reasons a pipe caller is refused. They are only logged.
var (
	errCallerUnknown      = errors.New("the caller's identity could not be read")
	errCallerOtherUser    = errors.New("the caller is not the user this agent runs as")
	errCallerLowIntegrity = errors.New("the caller runs below medium integrity")
	errCallerAppContainer = errors.New("the caller runs in an AppContainer")
	errCallerRestricted   = errors.New("the caller has a restricted token")
)

// callerToken is what is read from the access token of the process at the other end of a pipe.
type callerToken struct {
	UserSID      string // the token's user, as the text of a SID such as S-1-5-21-...
	IntegrityRID uint32 // last sub-authority of the token's integrity level SID; 0 when it was not read
	AppContainer bool
	Restricted   bool // the token has restricting SIDs (a CreateRestrictedToken product)
}

// admitCaller returns an error unless the caller's user is exactly serverSID and its token is at medium integrity or
// higher, not an AppContainer and not restricted. A missing value is refused.
func admitCaller(c callerToken, serverSID string) error {
	switch {
	case serverSID == "" || c.UserSID == "":
		return errCallerUnknown
	case c.UserSID != serverSID:
		return errCallerOtherUser
	case c.AppContainer:
		return errCallerAppContainer
	case c.Restricted:
		return errCallerRestricted
	case c.IntegrityRID < integrityMedium:
		return errCallerLowIntegrity
	}
	return nil
}

// sidPattern matches the text form of a SID: revision 1, an authority, then at least one sub-authority.
var sidPattern = regexp.MustCompile(`^S-1-[0-9]{1,10}(-[0-9]{1,10}){1,15}$`)

// validSID reports whether s is the text form of a SID.
func validSID(s string) bool { return sidPattern.MatchString(s) }

// PipeName returns the pipe name for the user with SID userSID and the data directory dataDir, or "" when userSID is
// not a SID. The name is the SID plus a digest of the cleaned, case-folded directory path.
func PipeName(userSID, dataDir string) string {
	if !validSID(userSID) {
		return ""
	}
	norm := strings.ToLower(strings.ReplaceAll(filepath.Clean(dataDir), "/", `\`))
	sum := sha256.Sum256([]byte(norm))
	return pipeNamePrefix + userSID + "-" + hex.EncodeToString(sum[:8])
}

// pipeSDDL returns the pipe's access list in SDDL text, or an error when userSID is not a SID. The list is protected,
// denies network logons, and grants generic read and write to userSID only. Generic write includes creating pipe
// instances.
func pipeSDDL(userSID string) (string, error) {
	if !validSID(userSID) {
		return "", fmt.Errorf("localapi: %q is not a SID", userSID)
	}
	return "D:P(D;;GA;;;NU)(A;;GRGW;;;" + userSID + ")", nil
}
