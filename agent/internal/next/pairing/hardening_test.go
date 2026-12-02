package pairing

import (
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

// guessesFrom prepares one wrong-code pairing attempt per source, each with its
// own device proof, so they can be fired at the service at the same moment.
func (e *env) guessesFrom(srcs []string) []PairInput {
	e.t.Helper()
	ins := make([]PairInput, len(srcs))
	for i, src := range srcs {
		in := e.pairInput(newPhone("probe", 9), wrongCode)
		in.RemoteIP = src
		ins[i] = in
	}
	return ins
}

// fireTogether runs every attempt on its own goroutine and counts the error
// codes that came back.
func (e *env) fireTogether(ins []PairInput) map[string]int {
	e.t.Helper()
	var wg sync.WaitGroup
	var mu sync.Mutex
	got := map[string]int{}
	for _, in := range ins {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := e.svc.PairWithCode(in)
			code, _ := CodeOf(err)
			mu.Lock()
			got[code]++
			mu.Unlock()
		}()
	}
	wg.Wait()
	return got
}

func TestConcurrentWrongGuessesFromOneSourceCannotOverrunTheLock(t *testing.T) {
	e := newEnv(t)
	srcs := make([]string, 30)
	for i := range srcs {
		srcs[i] = "192.0.2.50:" + itoa(1000+i) // one address, many ports: one source
	}
	got := e.fireTogether(e.guessesFrom(srcs))
	if got["INVALID_CODE"] != LockoutAttempts || got["RATE_LIMITED"] != len(srcs)-LockoutAttempts {
		t.Fatalf("outcomes = %v, want exactly %d wrong guesses looked up and the rest refused", got, LockoutAttempts)
	}
}

func TestConcurrentWrongGuessesFromManySourcesCannotOverrunTheFloodBudget(t *testing.T) {
	e := newEnv(t)
	srcs := make([]string, 100)
	for i := range srcs {
		srcs[i] = "198.51.100." + itoa(i+1) + ":1"
	}
	got := e.fireTogether(e.guessesFrom(srcs))
	if got["INVALID_CODE"] != guessBudgetPerMin || got["RATE_LIMITED"] != len(srcs)-guessBudgetPerMin {
		t.Fatalf("outcomes = %v, want exactly %d looked up and the rest refused", got, guessBudgetPerMin)
	}
}

func TestAGuessThatTurnsOutRightIsNotCountedEvenAsTheFifth(t *testing.T) {
	e := newEnv(t)
	good, _ := e.svc.Mint(0)
	for i := 0; i < LockoutAttempts-1; i++ {
		wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "INVALID_CODE")
	}
	if _, err := e.svc.PairWithCode(e.pairInput(newPhone("client-1", 1), good.Code)); err != nil {
		t.Fatalf("the right code as the fifth attempt: %v", err)
	}
	if strings.Contains(e.log.actions(), ActionPairLocked) {
		t.Fatalf("audit = %s, a right code wrote a lock row", e.log.actions())
	}
	for i := 0; i < LockoutAttempts-1; i++ { // the count started again
		wantCode(t, e.wrongGuessFrom(srcA, wrongCode), "INVALID_CODE")
	}
	// The flood budget was given back too: 4+1+4 attempts counted only the 8 wrong ones.
	if e.svc.guessBudget.Exhausted("") {
		t.Fatal("flood budget exhausted")
	}
}

func TestLockTableReserveRefusesALockedSourceAndRefundUndoesTheLock(t *testing.T) {
	clk := &clock{t: t0}
	tab := newLockTable(10, clk.now)
	var ev lockEvent
	for i := 0; i < LockoutAttempts-1; i++ {
		var ok bool
		if ev, ok = tab.Reserve("a"); !ok || ev.locked {
			t.Fatalf("reserve %d = %+v %v", i, ev, ok)
		}
	}
	ev, ok := tab.Reserve("a") // the fifth guess locks while its code is still unchecked
	if !ok || !ev.locked || !tab.Locked("a") {
		t.Fatalf("fifth reserve = %+v %v, want the source locked", ev, ok)
	}
	if _, ok := tab.Reserve("a"); ok {
		t.Fatal("a locked source was served")
	}
	tab.Refund("a", ev) // the code was right after all
	if tab.Locked("a") {
		t.Fatal("still locked after the refund")
	}
	if ev, ok := tab.Reserve("a"); !ok || !ev.locked || ev.duration != LockoutBase {
		t.Fatalf("after the refund the next fifth guess = %+v %v, want a first lock of %v", ev, ok, LockoutBase)
	}
}

func TestOverflowBucketAgesLikeOtherEntriesButNeverDropsAnActiveLock(t *testing.T) {
	clk := &clock{t: t0}
	tab := newLockTable(1, clk.now)
	for i := 0; i < LockoutAttempts; i++ {
		tab.Fail("held") // the only slot is a locked source
	}
	for i := 0; i < LockoutAttempts; i++ {
		tab.Fail("x") // the bucket locks
	}
	clk.advance(LockoutBase - time.Second)
	if !tab.Locked("x") {
		t.Fatal("an active overflow lock was dropped")
	}
	if ev := tab.Fail("y"); ev.wrong != LockoutAttempts {
		t.Fatalf("during the lock the bucket count = %d, want it kept", ev.wrong)
	}
	// Idle for the whole history time after the (second) lock ended: forgotten, count from one.
	clk.advance(historyIdleTTL + 4*LockoutBase)
	tab.Fail("held") // the first slot's lock is over too; nothing is evicted by this
	if ev := tab.Fail("z"); !ev.overflowUsed || ev.wrong != 1 || ev.locked {
		t.Fatalf("a bucket idle for its history time = %+v, want a fresh count of 1", ev)
	}
}

func TestOverflowBucketForgetsAnIdleCount(t *testing.T) {
	clk := &clock{t: t0}
	tab := newLockTable(1, clk.now)
	for i := 0; i < LockoutAttempts; i++ {
		tab.Fail("held")
	}
	tab.Fail("x")
	tab.Fail("y")
	clk.advance(counterIdleTTL)
	if ev := tab.Fail("z"); ev.wrong != 1 {
		t.Fatalf("an idle bucket count = %d, want it forgotten", ev.wrong)
	}
}

func TestNewSourceAfterAnEntryExpiresGetsItsOwnEntryNotTheOverflowBucket(t *testing.T) {
	clk := &clock{t: t0}
	tab := newLockTable(2, clk.now)
	for _, key := range []string{"a", "b"} {
		for i := 0; i < LockoutAttempts; i++ {
			tab.Fail(key) // both slots hold locks that last far into the future
		}
	}
	tab.Fail("c")  // the table is full, so the sweep schedules the next one far away and c overflows
	tab.Clear("b") // frees a slot; the scheduled sweep stays far away
	tab.Fail("d")  // d takes the free slot; its count expires after counterIdleTTL
	clk.advance(counterIdleTTL)
	if ev := tab.Fail("e"); ev.overflowUsed || ev.wrong != 1 {
		t.Fatalf("a new source after d expired: overflowUsed=%v wrong=%d, want its own entry", ev.overflowUsed, ev.wrong)
	}
}

func TestTypedCodeThatFitsNoRequestCountsOnceForTheComputerNotOnEveryRequest(t *testing.T) {
	e := newEnv(t)
	ids := []string{e.startRequest(newPhone("client-1", 1), false), e.startRequest(newPhone("client-2", 2), false), e.startRequest(newPhone("client-3", 3), false)}
	wrong := "00000000"
	for _, p := range e.prompts {
		if strings.ReplaceAll(p.SAS, " ", "") == wrong {
			wrong = "11111111"
		}
	}
	for i := 0; i < PairTypedMisses; i++ {
		_, err := e.svc.ApproveTyped(local, "", wrong)
		wantCode(t, err, "INVALID_CODE")
	}
	for _, id := range ids { // none was charged, so none was closed
		if got := e.status(id); got != "pending" && got != "committed" {
			t.Fatalf("request %s is %s after codes that named none", id, got)
		}
	}
	if got := strings.Count(e.log.actions(), ActionPairCodeMismatch); got != PairTypedMisses+1 {
		t.Fatalf("audit = %s, want %d miss rows and one lock row", e.log.actions(), PairTypedMisses)
	}
	// Typed approval is locked now, even with the right code and a named request.
	digits := strings.ReplaceAll(e.prompts[0].SAS, " ", "")
	_, err := e.svc.ApproveTyped(local, "", digits)
	wantCode(t, err, "RATE_LIMITED")
	_, err = e.svc.ApproveTyped(local, ids[0], digits)
	wantCode(t, err, "RATE_LIMITED")
	e.clk.advance(PairTypedLock)
	if got, err := e.svc.ApproveTyped(local, "", digits); err != nil || got != ids[0] {
		t.Fatalf("after the lock: %q %v, want %q approved", got, err, ids[0])
	}
}

func TestTypedMismatchOnANamedRequestCountsOnThatRequestOnly(t *testing.T) {
	e := newEnv(t)
	a := e.startRequest(newPhone("client-1", 1), false)
	b := e.startRequest(newPhone("client-2", 2), false)
	wrong := "00000000"
	for _, p := range e.prompts {
		if strings.ReplaceAll(p.SAS, " ", "") == wrong {
			wrong = "11111111"
		}
	}
	for i := 0; i < PairTypedMismatches; i++ {
		_, err := e.svc.ApproveTyped(local, a, wrong)
		wantCode(t, err, "INVALID_CODE")
	}
	if got := e.status(a); got != "rejected" {
		t.Fatalf("the named request is %s, want closed", got)
	}
	if got := e.status(b); got == "rejected" {
		t.Fatal("another request was closed by mismatches on a")
	}
	if e.svc.typedMisses != 0 {
		t.Fatalf("typedMisses = %d, a named mismatch must not count for the computer", e.svc.typedMisses)
	}
}

func TestClearingAWiderPrefixClearsEverySourceInside(t *testing.T) {
	e := newEnv(t)
	inside := []string{"[2001:db8:1:1::5]:1", "[2001:db8:2:9::5]:1", "[2001:db8:ffff:ffff::5]:1"}
	outside := []string{"[2001:db9::5]:1", "198.51.100.7:1"}
	for _, src := range append(append([]string{}, inside...), outside...) {
		e.lockSource(src)
	}
	if n, err := e.svc.ClearLocks(local, "2001:db8::/32"); err != nil || n != len(inside) {
		t.Fatalf("ClearLocks(/32) = %d, %v, want %d", n, err, len(inside))
	}
	for _, src := range inside {
		if e.svc.locks.Locked(sourceKey(src)) {
			t.Errorf("%s is still locked", src)
		}
	}
	for _, src := range outside {
		if !e.svc.locks.Locked(sourceKey(src)) {
			t.Errorf("%s outside the prefix was cleared", src)
		}
	}
	if n, err := e.svc.ClearLocks(local, "198.51.100.0/24"); err != nil || n != 1 {
		t.Fatalf("ClearLocks(v4 /24) = %d, %v, want 1", n, err)
	}
	if n, err := e.svc.ClearLocks(local, "2001:db9::/64"); err != nil || n != 1 {
		t.Fatalf("ClearLocks(one /64) = %d, %v, want 1", n, err)
	}
	_, err := e.svc.ClearLocks(local, "not an address")
	wantCode(t, err, "BAD_REQUEST")
}

func TestTwoAttemptsCannotSpendOneQRSecret(t *testing.T) {
	e := newEnv(t)
	m, _ := e.svc.Generate(PC, GenerateRequest{}, nil)
	var wg sync.WaitGroup
	var mu sync.Mutex
	spent := 0
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if e.svc.qr.spend(m.Code, e.clk.now()) {
				mu.Lock()
				spent++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if spent != 1 {
		t.Fatalf("%d attempts spent one secret, want 1", spent)
	}
}

func TestAFailedMintKeepsTheOldQRLiveAndTracked(t *testing.T) {
	e := newEnv(t)
	first, err := e.svc.Generate(PC, GenerateRequest{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	old := e.svc.qr.current()
	e.db.Close() // the store fails from here on
	if _, err := e.svc.Generate(PC, GenerateRequest{}, nil); err == nil {
		t.Fatal("a mint on a failing store reported success")
	}
	if cur := e.svc.qr.current(); cur != old || cur == nil || first.Code == "" {
		t.Fatalf("live QR after a failed mint = %v, want the old one still tracked", cur)
	}
}

func TestFloodBudgetRefusalCarriesRetryAfter(t *testing.T) {
	e := newEnv(t)
	for i := 0; i < guessBudgetPerMin; i++ {
		wantCode(t, e.wrongGuessFrom("198.51.100."+itoa(i+1)+":1", wrongCode), "INVALID_CODE")
	}
	e.clk.advance(20 * time.Second)
	err := e.wrongGuessFrom("203.0.113.9:1", wrongCode)
	wantCode(t, err, "RATE_LIMITED")
	var re *RetryError
	if !errors.As(err, &re) || re.After != RateWindow-20*time.Second {
		t.Fatalf("error = %#v, want a RetryError with %v left of the window", err, RateWindow-20*time.Second)
	}
	if !errors.Is(err, ErrRateLimited) {
		t.Fatal("a RetryError no longer matches ErrRateLimited")
	}
}

func TestOnlyThePairingLockTableOverflows(t *testing.T) {
	clk := &clock{t: t0}
	l := newLimiter(5, time.Minute, 1, clk.now)
	if !l.Allow("a") {
		t.Fatal("first key refused")
	}
	if l.Allow("b") {
		t.Fatal("a full limiter table admitted a new key")
	}
}

func TestRevokeCodeEndsAnUnspentCode(t *testing.T) {
	e := newEnv(t)
	m, _ := e.svc.Mint(0)
	if !e.svc.CodeLive(m.Code) {
		t.Fatal("a fresh code is not live")
	}
	if ok, err := e.svc.RevokeCode(m.Code); err != nil || !ok {
		t.Fatalf("RevokeCode = %v, %v", ok, err)
	}
	if e.svc.CodeLive(m.Code) {
		t.Fatal("a revoked code is still live")
	}
	if ok, err := e.svc.RevokeCode(m.Code); err != nil || ok {
		t.Fatalf("second RevokeCode = %v, %v, want false", ok, err)
	}
}
