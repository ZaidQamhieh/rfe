//go:build !unix && !windows

package localapi

func checkSupported() error { return ErrNotSupported }

// currentUser returns an empty user where the local API is not supported.
func currentUser() string { return "" }

// bind returns ErrNotSupported on this platform.
func bind(string, string, PeerCredFunc) (*endpoint, error) { return nil, ErrNotSupported }
