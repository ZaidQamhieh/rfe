package api

const msgAccountsGated = "signing in, registering and account keys over the network are turned off on this computer"

// accountGatedRoutes are the routes that create or prove an account over HTTPS: login, register, the account
// server's public key and its login assertion. They are served only while an account option is on.
var accountGatedRoutes = map[string]bool{
	routeKey(post, "/login"):              true,
	routeKey(post, "/register"):           true,
	routeKey(get, "/accounts/key"):        true,
	routeKey(post, "/accounts/assertion"): true,
}

// accountOptionOn reports whether either account option is switched on.
// An unwired option counts as off.
func (s *Server) accountOptionOn() bool {
	opt := s.cfg.Host.AccountOption
	return opt != nil && opt()
}

// checkAccountGate refuses a gated route over HTTPS with 403 ACCOUNTS_DISABLED while no account option is on.
// It runs before any credential is read.
func (s *Server) checkAccountGate(rt Route) error {
	if accountGatedRoutes[routeKey(rt.Method, rt.Pattern)] && !s.accountOptionOn() {
		return &apiError{kind: ErrAccountsOff, msg: msgAccountsGated}
	}
	return nil
}
