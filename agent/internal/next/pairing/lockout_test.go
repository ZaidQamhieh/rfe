package pairing

import (
	"math"
	"strings"
	"testing"
	"time"

	"github.com/ZaidQamhieh/rfe/agent/internal/next/store"
)

// wrongSrc is a source other than srcA for tests that need two.
const wrongSrc = "192.0.2.77:6000"

// wrongCode is a code no test ever mints.
const wrongCode = "WRONGWRO"

// wrongGuess makes one pairing attempt with a code that does not exist, from
// src, with a valid device proof so the code lookup is what fails.
func (e *env) wrongGuessFrom(src, code string) error {
	e.t.Helper()
	p := newPhone("probe", 9)
	in := e.pairInput(p, code)
	in.RemoteIP = src
	_, err := e.svc.PairWithCode(in)
	return err
}

// lockSource makes five wrong guesses from src and returns the sixth's error.
func (e *env) lockSource(src string) {
	e.t.Helper()
	for i := 0; i < LockoutAttempts; i++ {
		wantCode(e.t, e.wrongGuessFrom(src, wrongCode), "INVALID_CODE")
	}
}

// local is the actor of the owner at the computer.
var local = Actor{Name: "local:1000", Admin: true}

// auditHolds reports whether any audit row holds s anywhere.
func (r *recorder) holds(s string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, e := range r.ev {
		if strings.Contains(e.Action+e.Actor+e.Target+e.Detail, s) {
			return true
		}
	}
	return false
}

func TestLockDurationDoublesAndSaturatesAtTheCap(t *testing.T) {
	cases := []struct {
		locks int
		want  time.Duration
	}{
		{0, 30 * time.Minute}, {1, time.Hour}, {2, 2 * time.Hour}, {3, 4 * time.Hour}, {4, 8 * time.Hour},
		{5, 16 * time.Hour}, {6, 32 * time.Hour}, {7, 64 * time.Hour}, {8, 128 * time.Hour},
		{9, LockoutCap}, {10, LockoutCap}, {64, LockoutCap}, {1 << 40, LockoutCap}, {math.MaxInt, LockoutCap},
	}
	for _, c := range cases {
		if got := lockDuration(c.locks); got != c.want {
			t.Errorf("lockDuration(%d) = %v, want %v", c.locks, got, c.want)
		}
	}
}

func TestLockTableDoublesPerEarlierLockAndHoldsUntilTheEnd(t *testing.T) {
	clk := &clock{t: t0}
	tab := newLockTable(10, clk.now)
	for n := 0; n < 12; n++ {
		want := lockDuration(n)
		var ev lockEvent
		for i := 0; i < LockoutAttempts; i++ {
			if tab.Locked("a") {
				t.Fatalf("lock %d: locked after %d wrong guesses", n, i)
			}
			ev = tab.Fail("a")
			if (i < LockoutAttempts-1) == ev.locked && n == 0 {
				t.Fatalf("lock %d: guess %d locked=%v", n, i+1, ev.locked)
			}
			if ev.locked {
				break
			}
		}
		if !ev.locked || ev.duration != want {
			t.Fatalf("lock %d: event %+v, want a lock of %v", n, ev, want)
		}
		clk.advance(want - time.Nanosecond)
		if !tab.Locked("a") {
			t.Fatalf("lock %d: free %v early", n, time.Nanosecond)
		}
		clk.advance(time.Nanosecond)
		if tab.Locked("a") {
			t.Fatalf("lock %d: still locked at its end", n)
		}
	}
}

func TestLockTableFirstLockNeedsExactlyFiveWrongGuesses(t *testing.T) {
	tab := newLockTable(10, (&clock{t: t0}).now)
	for i := 1; i <= LockoutAttempts; i++ {
		ev := tab.Fail("a")
		if ev.locked != (i == LockoutAttempts) {
			t.Fatalf("guess %d: locked = %v", i, ev.locked)
		}
	}
}

func TestLockTableNeverEvictsActiveLockAndSharesAnOverflowBucket(t *testing.T) {
	clk := &clock{t: t0}
	tab := newLockTable(3, clk.now)
	for _, k := range []string{"a", "b", "c"} {
		for i := 0; i < LockoutAttempts; i++ {
			tab.Fail(k)
		}
	}
	// A fourth source finds the table full of locks: it shares one bucket.
	ev := tab.Fail("d")
	if !ev.overflowUsed || !ev.overflowNew {
		t.Fatalf("first overflow guess = %+v, want overflowUsed and a warning", ev)
	}
	if ev = tab.Fail("e"); !ev.overflowUsed || ev.overflowNew {
		t.Fatalf("second overflow guess within a minute = %+v, want no second warning", ev)
	}
	for i := 0; i < LockoutAttempts-2; i++ { // same 5-then-lock rule, counted over the whole bucket
		ev = tab.Fail("f")
	}
	if !ev.locked || ev.duration != LockoutBase {
		t.Fatalf("overflow bucket after more guesses = %+v, want a lock of %v", ev, LockoutBase)
	}
	for _, k := range []string{"a", "b", "c", "d", "zzz"} {
		if !tab.Locked(k) {
			t.Errorf("source %q is not locked while the table is full and locked", k)
		}
	}
	clk.advance(time.Minute)
	if ev = tab.Fail("g"); !ev.overflowNew {
		t.Fatalf("a new minute: %+v, want a new warning", ev)
	}
	// Locks and their history outlive the cap before any of them can go.
	clk.advance(LockoutCap + LockoutBase)
	if ev = tab.Fail("h"); ev.overflowUsed {
		t.Fatalf("after the history aged out the table still overflows: %+v", ev)
	}
}

func TestLockTableSizeNeverPassesItsCapacity(t *testing.T) {
	tab := newLockTable(5, (&clock{t: t0}).now)
	for i := 0; i < 50; i++ {
		tab.Fail("src" + itoa(i))
	}
	if len(tab.m) > 5 {
		t.Fatalf("table holds %d sources, want at most 5", len(tab.m))
	}
	if MaxSourceEntries != 100000 {
		t.Fatalf("MaxSourceEntries = %d, want 100000", MaxSourceEntries)
	}
}

func TestFR16FiveWrongGuessesLockASourceThirtyMinutesAndTheSixthIsRefusedEvenWhenRight(t *testing.T) {
	e := newEnv(t)
	good, _ := e.svc.Mint(0)
	e.lockSource(srcA)
	wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "RATE_LIMITED")
	wantCode(t, e.wrongGuessFrom("192.0.2.10:9999", good.Code), "RATE_LIMITED") // right code, same address, another port
	e.clk.advance(LockoutBase - time.Second)
	wantCode(t, e.wrongGuessFrom(srcA, good.Code), "RATE_LIMITED")
	e.clk.advance(time.Second)
	if _, err := e.svc.PairWithCode(e.pairInput(newPhone("client-1", 1), good.Code)); err != nil {
		t.Fatalf("the right code after the lock: %v", err)
	}
	if !strings.Contains(e.log.actions(), ActionPairLocked) || !strings.Contains(e.log.actions(), ActionPairLockReset) {
		t.Fatalf("audit = %s, want %s and %s", e.log.actions(), ActionPairLocked, ActionPairLockReset)
	}
	if e.log.holds(wrongCode) || e.log.holds(good.Code) {
		t.Fatal("an audit row holds a guessed or a real code")
	}
}

func TestFR16ALockedSourceDoesNotLockOthers(t *testing.T) {
	e := newEnv(t)
	e.lockSource(srcA)
	wantCode(t, e.wrongGuessFrom(wrongSrc, wrongCode), "INVALID_CODE")
}

func TestFR16TheNextWrongGuessAfterALockLocksAgainTwiceAsLong(t *testing.T) {
	e := newEnv(t)
	e.lockSource(srcA)
	e.clk.advance(LockoutBase)
	wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "INVALID_CODE") // locks again
	e.clk.advance(LockoutBase)
	wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "RATE_LIMITED") // 30 min of 60 passed
	e.clk.advance(LockoutBase)
	wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "INVALID_CODE")
}

func TestFR16AnIPv6PrefixIsOneSource(t *testing.T) {
	e := newEnv(t)
	for i := 0; i < LockoutAttempts; i++ {
		wantCode(t, e.wrongGuessFrom("[2001:db8:1:2::"+string("0123456789"[i])+"]:1", wrongCode), "INVALID_CODE")
	}
	wantCode(t, e.wrongGuessFrom("[2001:db8:1:2:ffff::1]:1", wrongCode), "RATE_LIMITED")
	wantCode(t, e.wrongGuessFrom("[2001:db8:1:3::1]:1", wrongCode), "INVALID_CODE")
}

func TestFR16OneCounterAcrossPairRegisterAndQR(t *testing.T) {
	e := newEnv(t)
	qr, err := e.svc.Generate(PC, GenerateRequest{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "INVALID_CODE")
	wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "INVALID_CODE")
	p := newPhone("probe", 9)
	for i := 0; i < 2; i++ {
		pr := e.proof(p)
		_, err := e.svc.Register(RegisterInput{Code: wrongCode, Username: "owner", Password: testPassword, DeviceID: p.id, PublicKey: p.pub, Nonce: pr.Nonce, Signature: pr.Signature, RemoteIP: srcA})
		wantCode(t, err, "INVALID_CODE")
	}
	// A guess shaped like a QR secret (right length, not the live one) counts too.
	wantCode(t, e.wrongGuessFrom(srcA, strings.Repeat("0", len(qr.Code))), "INVALID_CODE")
	wantCode(t, e.wrongGuessFrom(srcA, qr.Code), "RATE_LIMITED") // the real secret, but the source is locked
	e.clk.advance(LockoutBase)                                   // the 5 minute QR ended meanwhile; a new one pairs once the lock is over
	qr, _ = e.svc.Generate(PC, GenerateRequest{}, nil)
	if _, err := e.svc.PairWithCode(e.pairInput(newPhone("client-1", 1), qr.Code)); err != nil {
		t.Fatalf("a live QR after the lock: %v", err)
	}
}

func TestFR16CheckOrderSourceLockThenQRThenGuessBudgetThenLookup(t *testing.T) {
	e := newEnv(t)
	good, _ := e.svc.Mint(0)
	qr, _ := e.svc.Generate(PC, GenerateRequest{}, nil)
	// 1. a locked source is refused first, even with the live QR.
	e.lockSource(srcA)
	wantCode(t, e.wrongGuessFrom(srcA, qr.Code), "RATE_LIMITED")
	if n, err := e.svc.ClearLocks(local, ""); err != nil || n != 1 {
		t.Fatalf("ClearLocks = %d, %v, want 1 lock ended", n, err)
	}
	// 2. the shared wrong-guess budget (40 a minute) refuses an ordinary code, not the QR.
	for i := 1; i <= guessBudgetPerMin-LockoutAttempts; i++ { // the five guesses that locked srcA count too
		wantCode(t, e.wrongGuessFrom("203.0.113."+itoa(i)+":1", wrongCode), "INVALID_CODE")
	}
	wantCode(t, e.wrongGuessFrom("203.0.113.100:1", good.Code), "RATE_LIMITED")
	if _, err := e.svc.PairWithCode(e.pairInput(newPhone("client-1", 1), qr.Code)); err != nil {
		t.Fatalf("the live QR while the guess budget is spent: %v", err)
	}
	// 3. the budget is a window: the ordinary code was not spent by the refusal.
	e.clk.advance(RateWindow)
	if _, err := e.svc.PairWithCode(e.pairInput(newPhone("client-2", 2), good.Code)); err != nil {
		t.Fatalf("the ordinary code after the window: %v", err)
	}
}

func TestFR16ALockTableOverflowWritesAWarningRow(t *testing.T) {
	e := newEnv(t)
	e.svc.locks = newLockTable(1, e.clk.now)
	wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "INVALID_CODE")
	wantCode(t, e.wrongGuessFrom(wrongSrc, wrongCode), "INVALID_CODE")
	wantCode(t, e.wrongGuessFrom("198.51.100.5:1", wrongCode), "INVALID_CODE")
	if got := strings.Count(e.log.actions(), ActionPairLockOverflow); got != 1 {
		t.Fatalf("audit = %s, want one %s row in the minute", e.log.actions(), ActionPairLockOverflow)
	}
}

func TestFR16OnlyTheLocalOwnerClearsLocksAndTheRowNamesNoSecret(t *testing.T) {
	e := newEnv(t)
	e.lockSource(srcA)
	e.lockSource("[2001:db8:1:2::1]:1")
	_, err := e.svc.ClearLocks(PC, "")
	wantCode(t, err, "FORBIDDEN")
	_, err = e.svc.ClearLocks(Actor{Name: "local:1000", Admin: true, DeviceID: "dev-1"}, "")
	wantCode(t, err, "FORBIDDEN") // a device that is named like the owner is still a device
	_, err = e.svc.ClearLocks(local, "not an address")
	wantCode(t, err, "BAD_REQUEST")
	if n, err := e.svc.ClearLocks(local, "2001:db8:1:2::/64"); err != nil || n != 1 {
		t.Fatalf("ClearLocks(prefix) = %d, %v", n, err)
	}
	wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "RATE_LIMITED")
	if n, err := e.svc.ClearLocks(local, "192.0.2.10"); err != nil || n != 1 {
		t.Fatalf("ClearLocks(address) = %d, %v", n, err)
	}
	wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "INVALID_CODE")
	if got := strings.Count(e.log.actions(), ActionPairLockCleared); got != 2 {
		t.Fatalf("audit = %s, want two %s rows", e.log.actions(), ActionPairLockCleared)
	}
}

func TestFR17QRSecretIsAtLeast16RandomBytesAndShorterIsRefused(t *testing.T) {
	e := newEnv(t)
	a, err := e.svc.Generate(PC, GenerateRequest{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(a.Code) < 2*16 || strings.Trim(a.Code, "0123456789abcdef") != "" || a.QR.PairingCode != a.Code {
		t.Fatalf("QR secret = %q", a.Code)
	}
	b, _ := e.svc.Generate(PC, GenerateRequest{}, nil)
	if a.Code == b.Code {
		t.Fatal("two QR secrets are equal")
	}
	if _, err := e.svc.mintQR(15, 0, store.PairingCode{}); err != ErrQRSecretTooShort {
		t.Fatalf("a 15 byte secret: err = %v, want ErrQRSecretTooShort", err)
	}
	if _, err := e.svc.PairWithCode(e.pairInput(newPhone("client-1", 1), b.Code)); err != nil {
		t.Fatalf("the live QR after a refused mint: %v", err)
	}
}

func TestFR17OneLiveQRAtATime(t *testing.T) {
	e := newEnv(t)
	a, _ := e.svc.Generate(PC, GenerateRequest{}, nil)
	b, _ := e.svc.Generate(PC, GenerateRequest{}, nil)
	wantCode(t, e.wrongGuessFrom(wrongSrc, a.Code), "INVALID_CODE")
	if _, err := e.svc.PairWithCode(e.pairInput(newPhone("client-1", 1), b.Code)); err != nil {
		t.Fatalf("the newest QR: %v", err)
	}
}

func TestFR17QRLivesFiveMinutesAtMostAndIsSpentOnce(t *testing.T) {
	e := newEnv(t)
	for _, secs := range []int64{0, 3600, 60} {
		m, err := e.svc.Generate(PC, GenerateRequest{TTLSeconds: secs}, nil)
		if err != nil {
			t.Fatal(err)
		}
		want := int64(300)
		if secs == 60 {
			want = 60
		}
		if m.ExpiresInSeconds != want {
			t.Fatalf("ttl %d: lives %d s, want %d", secs, m.ExpiresInSeconds, want)
		}
	}
	m, _ := e.svc.Generate(PC, GenerateRequest{}, nil)
	if _, err := e.svc.PairWithCode(e.pairInput(newPhone("client-1", 1), m.Code)); err != nil {
		t.Fatal(err)
	}
	wantCode(t, e.wrongGuessFrom(wrongSrc, m.Code), "INVALID_CODE") // spent
	m, _ = e.svc.Generate(PC, GenerateRequest{}, nil)
	e.clk.advance(MaxQRTTL + time.Second)
	wantCode(t, e.wrongGuessFrom(wrongSrc, m.Code), "INVALID_CODE") // five minutes are over
}

func TestFR17QRDiesWithItsDialogOrCommand(t *testing.T) {
	e := newEnv(t)
	m, _ := e.svc.Generate(PC, GenerateRequest{}, nil)
	if _, err := e.svc.InvalidateQR(Actor{}); err == nil {
		t.Fatal("a caller that is not an admin closed the QR")
	}
	if ok, err := e.svc.InvalidateQR(PC); err != nil || !ok {
		t.Fatalf("InvalidateQR = %v, %v", ok, err)
	}
	if ok, err := e.svc.InvalidateQR(PC); err != nil || ok {
		t.Fatalf("a second close = %v, %v, want false", ok, err)
	}
	wantCode(t, e.wrongGuessFrom(wrongSrc, m.Code), "INVALID_CODE")
	if !strings.Contains(e.log.actions(), ActionQRClosed) {
		t.Fatalf("audit = %s, want %s", e.log.actions(), ActionQRClosed)
	}
}

func TestFR17AnonymousWrongGuessesNeverAlterALiveQRNorALiveCode(t *testing.T) {
	e := newEnv(t)
	m, _ := e.svc.Generate(PC, GenerateRequest{}, nil)
	plain, _ := e.svc.Mint(0)
	for i := 0; i < LockoutAttempts-1; i++ {
		wantCode(t, e.wrongGuessFrom(wrongSrc, wrongCode), "INVALID_CODE")
	}
	if _, err := e.svc.PairWithCode(e.pairInput(newPhone("client-1", 1), m.Code)); err != nil {
		t.Fatalf("the QR after wrong guesses: %v", err)
	}
	if _, err := e.svc.PairWithCode(e.pairInput(newPhone("client-2", 2), plain.Code)); err != nil {
		t.Fatalf("the ordinary code after wrong guesses: %v", err)
	}
	if e.log.holds(m.Code) {
		t.Fatal("an audit row holds the QR secret")
	}
}

func TestFR17TheMatchCodeStaysEightDigitsAndFiveMismatchesCloseTheRequest(t *testing.T) {
	e := newEnv(t)
	id := e.startRequest(newPhone("client-1", 1), false)
	sas := e.prompts[0].SAS
	digits := strings.ReplaceAll(sas, " ", "")
	if len(digits) != 8 || strings.Trim(digits, "0123456789") != "" {
		t.Fatalf("match code %q is not 8 digits", sas)
	}
	wrong := "00000000"
	if digits == wrong {
		wrong = "11111111"
	}
	_, err := e.svc.ApproveTyped(PC, "", digits)
	wantCode(t, err, "FORBIDDEN") // only the local owner types it
	_, err = e.svc.ApproveTyped(local, id, "1234")
	wantCode(t, err, "BAD_REQUEST")
	for i := 1; i <= PairTypedMismatches; i++ {
		_, err = e.svc.ApproveTyped(local, id, wrong)
		wantCode(t, err, "INVALID_CODE")
	}
	if got := strings.Count(e.log.actions(), ActionPairCodeMismatch); got != PairTypedMismatches {
		t.Fatalf("audit = %s, want %d mismatch rows", e.log.actions(), PairTypedMismatches)
	}
	// The fifth mismatch closed it: even the right code finds nothing to approve.
	if _, err = e.svc.ApproveTyped(local, id, digits); err == nil {
		t.Fatal("a closed request was approved")
	}
	r, err := e.svc.Poll(id, PollNonce("", fixedNonce), srcA)
	if err != nil || r.Status != StatusRejected {
		t.Fatalf("poll after five mismatches = %+v %v, want rejected", r, err)
	}
	if e.log.holds(wrong) {
		t.Fatal("an audit row holds the typed code")
	}
}

func TestFR17FourMismatchesThenTheRightCodeApproves(t *testing.T) {
	e := newEnv(t)
	id := e.startRequest(newPhone("client-1", 1), false)
	digits := strings.ReplaceAll(e.prompts[0].SAS, " ", "")
	wrong := "00000000"
	if digits == wrong {
		wrong = "11111111"
	}
	for i := 0; i < PairTypedMismatches-1; i++ {
		_, err := e.svc.ApproveTyped(local, "", wrong)
		wantCode(t, err, "INVALID_CODE")
	}
	got, err := e.svc.ApproveTyped(local, "", digits)
	if err != nil || got != id {
		t.Fatalf("ApproveTyped = %q, %v, want %q", got, err, id)
	}
	r, err := e.svc.Poll(id, PollNonce("", fixedNonce), srcA)
	if err != nil || r.Status != StatusApproved {
		t.Fatalf("poll = %+v %v, want approved", r, err)
	}
}
