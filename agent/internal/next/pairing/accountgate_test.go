package pairing

import (
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/audit"
)

// ownerAccount registers the owner account "Owner" (password testPassword) from srcA and returns the device.
func (e *env) ownerAccount() phone {
	e.t.Helper()
	p := newPhone("client-1", 1)
	owner, err := e.svc.MintOwner(0)
	if err != nil {
		e.t.Fatal(err)
	}
	pr := e.proof(p)
	if _, err := e.svc.Register(RegisterInput{Code: owner.Code, Username: "Owner", Password: testPassword, DeviceID: p.id, PublicKey: p.pub, Nonce: pr.Nonce, Signature: pr.Signature, RemoteIP: srcA}); err != nil {
		e.t.Fatal(err)
	}
	return p
}

// guess is one password attempt at the account "Owner" from src, as POST /login makes it. A wrong password fails
// before the device proof is read, so the proof is left empty.
func (e *env) guess(src, password string) error {
	_, err := e.svc.Login(LoginInput{Username: "Owner", Password: password, Label: "x", DeviceID: "guesser", RemoteIP: src})
	return err
}

// retryAfter is the wait a refusal asks for (0 when it carries none).
func retryAfter(err error) time.Duration {
	var re *RetryError
	if errors.As(err, &re) {
		return re.After
	}
	return 0
}

// TestWrongPasswordsLockOneSourceNotTheAccount (FR-20): AccountFailures wrong passwords from source A lock A out of
// that account, for the login and for the adduser re-entry alike; source B and another account are unaffected.
func TestWrongPasswordsLockOneSourceNotTheAccount(t *testing.T) {
	e := newEnv(t)
	p := e.ownerAccount()
	const srcB = "198.51.100.7:4000"
	for i := 0; i < AccountFailures; i++ {
		e.clk.advance(7 * time.Second) // under the per-source rate of 10 logins a minute and past the gate's gap
		wantCode(t, e.guess(srcA, "wrong"), "INVALID_CREDENTIALS")
	}
	e.clk.advance(7 * time.Second)
	err := e.guess(srcA, testPassword)
	wantCode(t, err, "RATE_LIMITED")
	if retryAfter(err) <= 0 {
		t.Fatalf("a locked source gets no Retry-After: %v", err)
	}
	// The adduser re-entry reads the same counter: A is refused there too, with the right password.
	e.clk.advance(AccountCheckGap)
	ok, err := e.svc.CheckAccountPassword("Owner", testPassword, srcA)
	if ok || err == nil {
		t.Fatalf("CheckAccountPassword from the locked source = %v, %v, want a refusal", ok, err)
	}
	wantCode(t, err, "RATE_LIMITED")
	// Other sources and other accounts are not locked by A's failures.
	e.clk.advance(AccountCheckGap)
	if ok, err := e.svc.CheckAccountPassword("Owner", testPassword, srcB); err != nil || !ok {
		t.Fatalf("CheckAccountPassword from source B = %v, %v, want true", ok, err)
	}
	e.clk.advance(AccountCheckGap)
	pf := e.proof(p)
	if _, err := e.svc.Login(LoginInput{Username: "Owner", Password: testPassword, Label: "x", DeviceID: p.id, PublicKey: p.pub, Nonce: pf.Nonce, Signature: pf.Signature, RemoteIP: srcB}); err != nil {
		t.Fatalf("login from source B while A is locked: %v", err)
	}
	e.clk.advance(AccountCheckGap)
	if ok, err := e.svc.CheckAccountPassword("someone-else", "x", srcA); err != nil || ok {
		t.Fatalf("source A on another account = %v, %v, want a plain wrong password", ok, err)
	}
	// An IPv6 source is a /64: two addresses of one prefix share a counter.
	const v6a, v6b = "[2001:db8:1:2::1]:1", "[2001:db8:1:2:ffff::9]:1"
	for i := 0; i < AccountFailures; i++ {
		e.clk.advance(7 * time.Second)
		wantCode(t, e.guess(v6a, "wrong"), "INVALID_CREDENTIALS")
	}
	e.clk.advance(7 * time.Second)
	wantCode(t, e.guess(v6b, testPassword), "RATE_LIMITED")
}

// TestAdduserReentriesChargeTheSameCounterAsLogins (FR-20): wrong re-entries through CheckAccountPassword and
// wrong logins add up on one (account, source) counter.
func TestAdduserReentriesChargeTheSameCounterAsLogins(t *testing.T) {
	e := newEnv(t)
	e.ownerAccount()
	for i := 0; i < AccountFailures; i++ {
		e.clk.advance(7 * time.Second)
		if i%2 == 0 {
			wantCode(t, e.guess(srcA, "wrong"), "INVALID_CREDENTIALS")
			continue
		}
		if ok, err := e.svc.CheckAccountPassword("Owner", "wrong", srcA); ok || err != nil {
			t.Fatalf("wrong re-entry = %v, %v, want false, nil", ok, err)
		}
	}
	e.clk.advance(7 * time.Second)
	if _, err := e.svc.CheckAccountPassword("Owner", testPassword, srcA); err == nil {
		t.Fatal("the shared counter did not lock the source")
	}
}

// TestFiftySourcesStayWithinTheAccountGate (FR-20): 50 sources asking all the time for one hour get at most one
// password check per AccountCheckGap, at most 1800 in the hour, the slots go round the sources, and a refusal
// never waits.
func TestFiftySourcesStayWithinTheAccountGate(t *testing.T) {
	now := t0
	g := newAccountGate(func() time.Time { return now })
	const sources = 50
	const tick = 250 * time.Millisecond
	grants := make(map[int]int)
	var order []int
	var last time.Time
	total := 0
	for elapsed := time.Duration(0); elapsed < time.Hour; elapsed += tick {
		now = t0.Add(elapsed)
		for s := 0; s < sources; s++ {
			begin := time.Now()
			ok, wait := g.acquire("owner", fmt.Sprintf("src-%d", s))
			if d := time.Since(begin); d > 50*time.Millisecond {
				t.Fatalf("acquire waited %v: refusals must be immediate", d)
			}
			if !ok {
				if wait <= 0 || wait > AccountCheckGap {
					t.Fatalf("refusal asks to wait %v, want in (0, %v]", wait, AccountCheckGap)
				}
				continue
			}
			if total > 0 && now.Sub(last) < AccountCheckGap {
				t.Fatalf("two checks %v apart at +%v, want at least %v", now.Sub(last), elapsed, AccountCheckGap)
			}
			last = now
			total++
			grants[s]++
			order = append(order, s)
		}
	}
	if total > 1800 {
		t.Fatalf("%d checks in an hour, the ceiling is 1800", total)
	}
	if total < 1700 {
		t.Fatalf("only %d checks in an hour: the gate must keep the line moving", total)
	}
	seen := make(map[int]bool)
	for _, s := range order[:sources] {
		if seen[s] {
			t.Fatalf("source %d served twice before every source was served once: %v", s, order[:sources])
		}
		seen[s] = true
	}
	lo, hi := total, 0
	for s := 0; s < sources; s++ {
		lo, hi = min(lo, grants[s]), max(hi, grants[s])
	}
	if hi-lo > 1 {
		t.Fatalf("slots per source range from %d to %d, want round-robin within 1 (%v)", lo, hi, grants)
	}
}

// TestFiftyParallelLoginsReachOneCheck (FR-20): 50 sources guess one account in the same instant; exactly one
// password is checked, the other 49 are refused at once with 429 and a Retry-After, and nothing waits.
func TestFiftyParallelLoginsReachOneCheck(t *testing.T) {
	e := newEnv(t)
	e.ownerAccount()
	e.clk.advance(time.Minute)
	var wg sync.WaitGroup
	errs := make([]error, 50)
	begin := time.Now()
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs[i] = e.guess(fmt.Sprintf("203.0.113.%d:9", i+1), "wrong")
		}()
	}
	wg.Wait()
	if d := time.Since(begin); d > 5*time.Second {
		t.Fatalf("50 parallel guesses took %v, a refusal must not wait", d)
	}
	checked, refused := 0, 0
	for _, err := range errs {
		switch code, _ := CodeOf(err); code {
		case "INVALID_CREDENTIALS":
			checked++
		case "RATE_LIMITED":
			refused++
			if retryAfter(err) <= 0 {
				t.Fatalf("a refusal carries no Retry-After: %v", err)
			}
		default:
			t.Fatalf("unexpected answer %v", err)
		}
	}
	if checked != 1 || refused != 49 {
		t.Fatalf("checked %d, refused %d, want 1 and 49", checked, refused)
	}
}

// TestOwnerLogsInFromACleanSourceDuringADistributedGuess (FR-20): 50 sources guess for two minutes, each wrong
// guess spending one slot; the owner, arriving from a clean address, is refused once while a slot is busy and
// gets the next one, ahead of the guessers, with the right password.
func TestOwnerLogsInFromACleanSourceDuringADistributedGuess(t *testing.T) {
	e := newEnv(t)
	p := e.ownerAccount()
	e.clk.advance(time.Minute)
	guessers := make([]string, 50)
	for i := range guessers {
		guessers[i] = fmt.Sprintf("203.0.113.%d:9", i+1)
	}
	round := func() {
		for _, src := range guessers {
			_ = e.guess(src, "wrong")
		}
	}
	for i := 0; i < 70; i++ { // 140 s: every guesser has had a turn
		e.clk.advance(AccountCheckGap)
		round()
	}
	const clean = "198.51.100.99:1"
	owner := func() error {
		pf := e.proof(p)
		_, err := e.svc.Login(LoginInput{Username: "Owner", Password: testPassword, Label: "x", DeviceID: p.id, PublicKey: p.pub, Nonce: pf.Nonce, Signature: pf.Signature, RemoteIP: clean})
		return err
	}
	e.clk.advance(AccountCheckGap / 2) // mid-slot: the next check is not yet allowed
	err := owner()
	wantCode(t, err, "RATE_LIMITED")
	if retryAfter(err) <= 0 {
		t.Fatalf("the refusal carries no Retry-After: %v", err)
	}
	// The owner asks again when told to. Every source that was already waiting when it arrived goes first, at
	// most one per guesser; those who come after it, the guessers asking again, go behind it.
	var waited time.Duration
	for try := 0; ; try++ {
		if try > len(guessers) {
			t.Fatalf("the owner is still refused after %d slots (%v): %v", try, waited, err)
		}
		e.clk.advance(AccountCheckGap) // the next slot opens; the guessers ask first
		waited += AccountCheckGap
		round()
		if err = owner(); err == nil {
			break
		}
		wantCode(t, err, "RATE_LIMITED")
	}
	if waited > time.Duration(len(guessers))*AccountCheckGap {
		t.Fatalf("the owner waited %v, longer than one turn for each of the %d guessers", waited, len(guessers))
	}
	// Once in, the owner is served ahead of the guessers again when it comes back (it is the least recently
	// served only after every guesser has had a turn, so this only checks the account is not locked).
	e.clk.advance(time.Minute)
	if err := owner(); err != nil {
		t.Fatalf("the owner a minute after the guess: %v", err)
	}
}

// TestPasswordGuessRowsAreAnonymousAndSuccessRowsAreDevice (FR-20): who caused the row picks its retention class.
func TestPasswordGuessRowsAreAnonymousAndSuccessRowsAreDevice(t *testing.T) {
	e := newEnv(t)
	p := e.ownerAccount()
	e.clk.advance(time.Minute)
	wantCode(t, e.guess(srcA, "wrong"), "INVALID_CREDENTIALS")
	e.clk.advance(AccountCheckGap)
	pf := e.proof(p)
	if _, err := e.svc.Login(LoginInput{Username: "Owner", Password: testPassword, Label: "x", DeviceID: p.id, PublicKey: p.pub, Nonce: pf.Nonce, Signature: pf.Signature, RemoteIP: srcA}); err != nil {
		t.Fatal(err)
	}
	e.log.mu.Lock()
	defer e.log.mu.Unlock()
	classes := map[string]string{}
	for _, ev := range e.log.ev {
		classes[ev.Action] = ev.Class
	}
	if classes[audit.ActionLoginFailed] != audit.ClassAnonymous || classes[audit.ActionLogin] != audit.ClassDevice || classes[audit.ActionRegister] != audit.ClassDevice {
		t.Fatalf("classes by action = %v", classes)
	}
}
