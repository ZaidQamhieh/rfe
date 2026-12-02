//go:build windows

package localapi

import (
	"errors"
	"fmt"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	// tokenIsAppContainer is the TOKEN_INFORMATION_CLASS value of TokenIsAppContainer, which golang.org/x/sys does
	// not name.
	tokenIsAppContainer = 29
	// securityIdentification is the impersonation level that lets the server read the client's token but never act
	// as the client; anything below it (anonymous) carries no identity.
	securityIdentification = 1
)

var procImpersonateNamedPipeClient = windows.NewLazySystemDLL("advapi32.dll").NewProc("ImpersonateNamedPipeClient")

// callerResult holds the caller's token, or the error that prevented reading it.
type callerResult struct {
	tok callerToken
	err error
}

// identifyCaller returns the token of the client at the other end of the pipe connection h. Windows refuses to
// impersonate until the server has read from the pipe. The read runs on a goroutine locked to one OS thread, which
// is reverted afterwards; if the revert fails, the thread is discarded instead of reused.
func identifyCaller(h windows.Handle) (callerToken, error) {
	out := make(chan callerResult, 1)
	go func() {
		runtime.LockOSThread()
		unlock := true // false once the thread must not return to the pool
		defer func() {
			if unlock {
				runtime.UnlockOSThread()
			}
		}()
		if r, _, err := procImpersonateNamedPipeClient.Call(uintptr(h)); r == 0 {
			out <- callerResult{err: fmt.Errorf("ImpersonateNamedPipeClient: %w", err)}
			return
		}
		unlock = false // the thread now carries the client's identity
		tok, err := readThreadToken()
		if rerr := windows.RevertToSelf(); rerr != nil {
			out <- callerResult{err: fmt.Errorf("RevertToSelf failed, the thread is discarded: %w", errors.Join(rerr, err))}
			return // still locked: the thread is destroyed with this goroutine
		}
		unlock = true
		out <- callerResult{tok: tok, err: err}
	}()
	r := <-out
	return r.tok, r.err
}

// readThreadToken reads the token of the calling thread while it impersonates a pipe client. The token is opened
// as the process.
func readThreadToken() (callerToken, error) {
	var t windows.Token
	if err := windows.OpenThreadToken(windows.CurrentThread(), windows.TOKEN_QUERY, true, &t); err != nil {
		return callerToken{}, fmt.Errorf("OpenThreadToken: %w", err)
	}
	defer t.Close()
	level, err := tokenDword(t, windows.TokenImpersonationLevel)
	if err != nil {
		return callerToken{}, fmt.Errorf("impersonation level: %w", err)
	}
	if level < securityIdentification {
		return callerToken{}, errors.New("the client connected at the anonymous impersonation level")
	}
	return readToken(t)
}

// readToken reads the user, integrity level, AppContainer flag and restriction flag of t. It returns an error if any
// of them cannot be read.
func readToken(t windows.Token) (callerToken, error) {
	u, err := t.GetTokenUser()
	if err != nil {
		return callerToken{}, fmt.Errorf("token user: %w", err)
	}
	rid, err := tokenIntegrityRID(t)
	if err != nil {
		return callerToken{}, fmt.Errorf("integrity level: %w", err)
	}
	app, err := tokenDword(t, tokenIsAppContainer)
	if err != nil {
		return callerToken{}, fmt.Errorf("AppContainer flag: %w", err)
	}
	restricted, err := tokenDword(t, windows.TokenHasRestrictions)
	if err != nil {
		return callerToken{}, fmt.Errorf("restriction flag: %w", err)
	}
	return callerToken{UserSID: u.User.Sid.String(), IntegrityRID: rid, AppContainer: app != 0, Restricted: restricted != 0}, nil
}

// tokenInfo returns the raw GetTokenInformation result of class for t.
func tokenInfo(t windows.Token, class uint32) ([]byte, error) {
	var n uint32
	err := windows.GetTokenInformation(t, class, nil, 0, &n)
	if !errors.Is(err, windows.ERROR_INSUFFICIENT_BUFFER) || n == 0 {
		return nil, fmt.Errorf("size of token information %d: %w", class, err)
	}
	buf := make([]byte, n)
	if err := windows.GetTokenInformation(t, class, &buf[0], n, &n); err != nil {
		return nil, fmt.Errorf("token information %d: %w", class, err)
	}
	return buf[:n], nil
}

// tokenDword reads a token information class whose value is one 32-bit number.
func tokenDword(t windows.Token, class uint32) (uint32, error) {
	buf, err := tokenInfo(t, class)
	if err != nil {
		return 0, err
	}
	if len(buf) < 4 {
		return 0, fmt.Errorf("token information %d: %d bytes", class, len(buf))
	}
	return *(*uint32)(unsafe.Pointer(&buf[0])), nil
}

// tokenIntegrityRID returns the last sub-authority of the integrity level SID of t, which names the level.
func tokenIntegrityRID(t windows.Token) (uint32, error) {
	buf, err := tokenInfo(t, windows.TokenIntegrityLevel)
	if err != nil {
		return 0, err
	}
	if uintptr(len(buf)) < unsafe.Sizeof(windows.Tokenmandatorylabel{}) {
		return 0, errors.New("short mandatory label")
	}
	sid := (*windows.Tokenmandatorylabel)(unsafe.Pointer(&buf[0])).Label.Sid
	if sid == nil || sid.SubAuthorityCount() == 0 {
		return 0, errors.New("empty mandatory label SID")
	}
	rid := sid.SubAuthority(uint32(sid.SubAuthorityCount()) - 1)
	runtime.KeepAlive(buf) // sid points into buf
	return rid, nil
}
