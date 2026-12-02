package pairing

import (
	"errors"
	"net/http"
	"time"
)

// Error is a failure reported to the caller as-is, with its OpenAPI Error code
// and HTTP status. Any other error is an internal failure reported as 500.
type Error struct {
	Code    string
	Status  int
	Message string
}

// Error returns the message.
func (e *Error) Error() string { return e.Message }

// The errors the service returns, with their messages.
var (
	ErrRateLimited           = &Error{"RATE_LIMITED", http.StatusTooManyRequests, "too many attempts, try again later"}
	ErrLocked                = &Error{"RATE_LIMITED", http.StatusTooManyRequests, "the user is still locked"}
	ErrAmbiguousMatch        = &Error{"CONFLICT", http.StatusConflict, "more than one waiting request shows this match code; reject one of them and try again"}
	ErrTypedMismatch         = &Error{"INVALID_CODE", http.StatusBadRequest, "that code does not match a waiting request"}
	ErrLocalOnly             = &Error{"FORBIDDEN", http.StatusForbidden, "only the owner at the computer can do this"}
	ErrInvalidCode           = &Error{"INVALID_CODE", http.StatusUnauthorized, "invalid or expired pairing code"}
	ErrOwnerCodeNeedsAccount = &Error{"OWNER_CODE_NEEDS_ACCOUNT", http.StatusForbidden, "this is an owner code: create the account with it (username and password) instead of scanning it as a device"}
	ErrCodeCannotRegister    = &Error{"CODE_CANNOT_REGISTER", http.StatusForbidden, "this code can't create an account - run `rfe pair --owner` on the computer"}
	ErrAccountExists         = &Error{"ACCOUNT_ALREADY_EXISTS", http.StatusConflict, "this computer already has an account - log in instead, or ask the owner to add a device"}
	ErrUsernameTaken         = &Error{"USERNAME_TAKEN", http.StatusConflict, "that username is already registered on this computer"}
	ErrInvalidCredentials    = &Error{"INVALID_CREDENTIALS", http.StatusUnauthorized, "invalid username or password"}
	ErrDeviceKeyRequired     = &Error{"DEVICE_KEY_REQUIRED", http.StatusBadRequest, "devicePublicKey, nonce, and signature are required"}
	ErrInvalidNonce          = &Error{"INVALID_NONCE", http.StatusUnauthorized, "nonce missing, already used, or expired - fetch a fresh one from /v1/auth/challenge"}
	ErrInvalidSignature      = &Error{"INVALID_SIGNATURE", http.StatusUnauthorized, "signature does not match devicePublicKey"}
	ErrDeviceKeyMismatch     = &Error{"DEVICE_KEY_MISMATCH", http.StatusUnauthorized, "this device id is already bound to a different key - re-pair via QR code to reset trust"}
	ErrPairBusy              = &Error{"PAIR_BUSY", http.StatusTooManyRequests, "other pairing requests are waiting for approval on the computer"}
	ErrPairingClosed         = &Error{"PAIRING_CLOSED", http.StatusConflict, "pairing is not open on the computer: start adding a device there first"}
	ErrNotFound              = &Error{"NOT_FOUND", http.StatusNotFound, "pairing request not found or expired"}
	ErrForbidden             = &Error{"FORBIDDEN", http.StatusForbidden, "this needs an admin (login) session or the PC"}
	ErrUnauthorized          = &Error{"UNAUTHORIZED", http.StatusUnauthorized, "invalid or revoked token"}
	ErrDeviceNotFound        = &Error{"NOT_FOUND", http.StatusNotFound, "device not found"}
	ErrDeviceRevoked         = &Error{"CONFLICT", http.StatusConflict, "device is revoked; its settings can no longer be changed"}
)

// RetryError is an *Error that also carries how long the caller should wait,
// sent as Retry-After.
type RetryError struct {
	Err   *Error
	After time.Duration
}

// Error returns the message of the plain error.
func (e *RetryError) Error() string { return e.Err.Message }

// Unwrap returns the wrapped *Error.
func (e *RetryError) Unwrap() error { return e.Err }

// badRequest returns a BAD_REQUEST error with the given message.
func badRequest(msg string) *Error {
	return &Error{"BAD_REQUEST", http.StatusBadRequest, msg}
}

// CodeOf returns the OpenAPI error code of err and true, or "" and false when
// err is not one the service reports to the caller.
func CodeOf(err error) (string, bool) {
	var e *Error
	if errors.As(err, &e) {
		return e.Code, true
	}
	return "", false
}
