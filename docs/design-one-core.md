# One core: the CLI and the desktop share everything

Status: proposed (2026-11-23). Inputs: software-architect, security-engineer, integration-engineer and reliability-engineer reviews (kept in /tmp/claude-1000/plan/ while this session lives; their conclusions are folded in below). Precedent: Tailscale (CLI and GUI are thin clients of tailscaled's LocalAPI), Syncthing (the CLI wraps the REST API), Docker (CLI and Desktop talk to the engine).

## Problem (verified in code)
- Two writers. The CLI opens the database itself (agent/internal/next/daemon/admin.go:54-92) while the daemon runs; the daemon notices by polling (deviceswatch.go:35, settingswatch.go:20), up to 1 s late, with two copies of state.
- Two control paths in the desktop: pinned HTTPS (desktop/src-tauri/src/agent_client.rs) and a shell-out to the CLI (pairing_codes.rs:219-360), whose binary comes from PATH and may not match the daemon's version.
- Two JSON shapes for devices (CLI canBrowse vs API browse, admin.go:102 vs handlers_devices.go:43); "this PC" fills in fixed values (ui/v5-localpc.js:25-26).
- "Local" trust is the loopback IP (api/handlers_apps_policy.go:26-28): any OS user, and any tunnel to loopback, passes.
- The lock today is a pid file (launcher/lock.go), taken only by the launcher, downgrade and staging; the daemon, restore, backup and adduser take none.

## Target
1. The running daemon is the only writer. Every action is an API route with its openapi.yaml entry; the CLI and the desktop are clients of those routes.
2. A local socket (Unix socket; Windows named pipe) serves the same handler as HTTPS. A caller whose OS user equals the daemon's is the `local-owner` principal: admin, but roots, jail and read-only still apply. TCP loopback is an ordinary remote caller. Remote PCs keep pin + token.
3. One data-dir lock (flock / LockFileEx, file never deleted) taken before anything opens the data dir. Offline commands (setup, restore, selfcheck, downgrade, rollback-data, schema-info, import, --offline break-glass) run only while holding it; the daemon refuses to start while it is held.
4. One scenario table (protocol/scenarios/*.yaml) run through the Go client and the Rust client, over HTTPS and over the socket, against one real daemon. Types may be generated; clients stay hand-written (they carry timeouts, body caps, pin check, nonce handling).
[SUPERSEDED by FR-12: independent updates, no exact match] 5. CLI, daemon and desktop ship together. Local calls need an exact version match; remote PCs tolerate skew via apiVersion and features.

## Decisions (D1 to D7 recorded; the owner decided D2 and D4 and delegated the rest to the more secure option)
- D1 (owner: yes) The desktop and CLI on the PC itself are admin through the socket, with no pairing: being that OS user on that PC is the approval. Any other client (a desktop on another PC, a phone) joins by IP, then the PC owner accepts it on the PC (existing approve-on-PC flow), and gets only the grants given.
- D2 (decided 2026-11-23, see FR-13) update is local-owner only and never on HTTPS; account features over HTTPS only while an account option is on.
- D3 [SUPERSEDED by FR-12] (D3 (owner: yes, one updates, the other follows) Local version mismatch is a hard refusal that triggers the update: the host release (agent + desktop, one host-v tag) is applied together; if one side is newer, the other is updated to match before it works. Remote PCs are tolerated within the supported apiVersion range.
- D4 (decided 2026-11-23, see FR-14) A running daemon takes backups through POST /system/backups; the offline VACUUM INTO needs the lock.
- D5 The CLI tries the socket first; if the daemon is down it tries the lock without waiting; a held lock prints "agent is starting or busy, retry", never falls back to writing. Mutating commands write directly only with --offline.
- D6 Socket path is per data dir (not a shared XDG file) and is unlinked only by the lock holder.
- D7 Generate shared types only if the scenario suite finds drift; no generated clients.

## Security requirements (security-engineer)
- S1 Replace onThisComputer (IP) with "came in on the local socket and the peer check passed".
- S2 (status, 2026-11-24, commit 9560d9d): implemented in Go and Rust and cross-compiled for Windows; not run on Windows yet (a release gate). Windows: first pipe instance with FILE_FLAG_FIRST_PIPE_INSTANCE and PIPE_REJECT_REMOTE_CLIENTS, DACL owner only (deny network), user SID in the name; the daemon checks the client SID and the client checks the server SID. The daemon stays a per-user logon task, never SYSTEM.
- S3 Unix: parent dir must be 0700, owned by the euid, not a symlink; peer check by SO_PEERCRED / getpeereid on every connection; clients refuse a socket not owned by them; stale socket removed only if ours and connect fails.
- S4 Lock: open with O_NOFOLLOW|O_CLOEXEC, never unlink, refuse network filesystems, make sure children (sidecars, launcher re-exec) do not inherit it.
- S5 Rate limits and audit key on a LocalPeer (uid/SID, pid, exe) set in ConnContext; audit rows name `local:<uid>`; every local admin write is audited.
- Invariants: local-owner exists only for a socket peer equal to the daemon's user; approve-on-PC accept comes only from local-owner; remote callers always need pin + token.

## Reliability requirements (reliability-engineer)
- R1 datalock before daemon.go:218; bounded wait; the OS releases it on death.
- R2 A distinct "data dir locked" exit code; the launcher waits and retries without counting a failed attempt (so a CLI command during an exit-75 handover cannot mark a good version bad).
- R3 rollback-data, restore and backup take the lock themselves; the launcher never holds it across the child.
- R4 One socket path per data dir; leftover files are stale by definition under the lock.
- R5 The desktop keeps the transport it chose for an operation; reconnect with backoff (events.rs 1 s to 60 s); upload and download resume already work from server state (transfers.rs:1830-1852, 1537-1545).
- R6 Keep devicesWatcher/settingsWatcher and the old CLI JSON shape for one release so an old CLI on PATH stays safe; delete them in the last step.

## Contract changes (integration-engineer)
- New routes: POST /users (adduser), POST /system/backups, /system/update (check, stage, apply), each with its openapi edit in the same commit.
- /health shows version and features to the local principal (I3); add the feature `local-api`.
- apps policy trust by transport (I2), shipped in the same release as the desktop local transport.
- The desktop needs a Local connector (hyper-based unix socket / tokio NamedPipeClient); reqwest 0.12 support is unverified (I6) and is decided in the spike.

## Plan (each step ships feat then fix; nothing is pushed without approval)
0. Decisions: owner answers D1-D4. Spike: Rust client over a Unix socket and a Windows pipe; Go peer-credential check on all three OSes.
1. datalock package plus daemon, restore, backup, adduser, update take it; launcher exit-code handling (R1, R2, R3). Tests: TestLockReleasedAfterSIGKILL, TestLockNotInheritedBySidecar, TestHandoverRaceWithOfflineCommand, TestRollbackDataTakesLock, TestRestoreTargetLocked, TestWindowsLockDelayedRelease.
2. localapi package: socket/pipe listener serving api.New, peer checks, local-owner principal, LocalPeer in limiter and audit, health feature local-api, onThisComputer replaced (S1-S5, R4). Tests: TestStaleSocketReclaimed, TestSocketCollisionTwoDataDirs, second-OS-user refused, TCP loopback not local-owner, pipe squat, Windows DACL.
3. Missing routes: POST /users, POST /system/backups, /system/update with openapi edits and authz capability tests.
4. Go client package; CLI online commands use it; offline rules D5; adminDevice shape frozen for compatibility. Test: TestCLINoFallbackWhileStarting.
5. Desktop: Local transport; "this PC" handlers use the HTTP client; version gate on the local-api feature; keep the shell-out fallback for one release.
6. Scenario suite (11 scenarios from the integration review) through both clients and both transports; becomes a CI gate.
7. Cleanup release: delete the shell-out (pairing_codes.rs local_admin, run_cli, local_agent_bin), v5-localpc.js hard-coded fields, the watchers and the CLI's duplicate device JSON.

## Rollback
1 revert the commit (lock file is inert). 2 additive; add a kill switch flag. 3 additive. 4 --offline stays as the escape hatch. 5 gated on the health feature; HTTPS and CLI paths stay one release. 7 only after a release with no skew; rollback is reverting the release.

## Not verified yet
reqwest Unix-socket support; Windows pipe behaviour (docs only); who calls PrepareForCopy; upgrade/apply.go past line 116; the desktop upload and events code beyond the resume and reconnect paths.

## Requirements review (requirements, security, performance, dependency agents, 2026-11-23)
Full lists: the requirements agent produced FR-1..11, QR-1..4, 16 open questions, 6 conflicts (kept in /tmp/claude-1000/plan/ while the session lives). Changes to the design from the four checks:

### Security (all adopted as requirements)
- SR-1 local-owner only on socket/pipe with peer uid/SID equal to the daemon's, checked per connection. Root/Administrator who are not that user are refused. No IP, header or token confers it. Other OS users pair by IP and are accepted like any client.
- SR-2 public routes (/pair*, /register, /login) are not served on the socket, or are keyed per LocalPeer.
- SR-3 updates come only from the signed channels (agent manifest keys, desktop SHA256SUMS key); never from a peer, the other component or request input; never lower than either installed version; a remote peer's version never triggers one.
- SR-4 revoke, remove, reject-pairing and read-only stay available during a version mismatch and a failed update; no update loop after a rollback marks a version bad.
- SR-5 offline commands need euid = data-dir owner, data dir 0700, lock opened O_NOFOLLOW; offline writes are audited (actor offline:<uid>; FR-9 allows the actor to differ).
[AMENDED by FR-13: adduser over HTTPS only while an account option is on, with re-authentication; update stays local-owner only] - SR-6 update, adduser and apps-policy PUT are local-owner only.
- SR-7 the pairing approver and the code minter are named and audited. OWNER DECISION (S2): today a password-login phone or web admin can approve pairings and mint codes from anywhere (routes.go:141-144; mobile agentClient.ts:571-582). Either (a) local-owner only (tighter; removes phone/web approve) or (b) local-owner or an admin device, audited.
- SR-8 the old CLI shell-out stays same-user only until step 7; its direct writes are a known audit gap until then.
- FR-9 becomes: every local admin write is audited (apps policy, jail, update, adduser, offline), actor local:<uid>; rows never hold codes, tokens or passwords.
[AMENDED by FR-13] - FR-1 clarified: update, adduser and apps policy stay socket-only, so "same" means same results and audit, not the same authorization over HTTPS.
- The "device jailed to P" accept line in FR-2 is wrong (local-owner is not a device); replace with: roots and read-only apply to local-owner.
- Residual: pairing by IP lets anyone reaching the IP fill the 3-slot pending queue (denial of pairing); decide whether the per-IP cap is enough on internet-exposed installs. C2 (AppImage desktop plus agent-only install) crosses two signing channels; decide which key set governs.
- 14 negative tests listed in the security review (loopback token 403, second-user and root peer refused, squatted socket refused, bad/older/equal/http update refused, mismatch keeps revoke working, offline under wrong euid refused, audit rows hold no secrets).

### Performance (measured on Linux tmpfs, synthetic; no regression found)
- Unix socket HTTP/1.1 is far faster than TCP+TLS+h2 (48 us vs 654 us fresh request; 8.7 GB/s vs 0.8 GB/s download). Removing the watchers saves nothing measurable (25 us per poll). The lock releases in 0.25 ms after SIGKILL.
- P1 TCP+TLS throughput and latency within 10% of the pre-change commit; use HTTP/1.1 on the socket, not h2c (h2c costs 6.5x bulk throughput).
- P2 a CLI command via the socket is at most 1 ms above an empty process.
- P3 the lock waits by blocking flock or polls at 50 ms or less (never 1 s); bound 10 s; a normal exit-75 handover adds at most 250 ms.
- P4 100k-entry listing within 10% of baseline (measure on the real handler).
- P5 audit retention is 5000 rows: a local script writing 10k rows must not evict pair.* and login.* events (separate retention class or a write budget).
- P6 every API write path publishes the SSE devices event and drops uploads of revoked devices (the watchers do this today).
- P7 LocalPeer has its own rate-limit bucket.
- P8 the desktop version check never blocks first paint (cached, timeout 1 s or less).
- P9 re-run the SQLite benchmark on a real disk; audit write p99 under 20 ms.
- Not measured: real handlers, peer-credential cost, Windows pipe and LockFileEx, Rust client, disk fsync.

### Dependencies
- reqwest 0.12.28 already has unix_socket (0.12.23) and windows_named_pipe (0.12.27): no new Rust HTTP crate, but the desktop adds hyper and hyper-util as direct dependencies (already in the lock) because reqwest 0.12.28 has no connector hook; its unix_socket and windows_named_pipe features do not exist (spike); stay on 0.12 (do not move to 0.13). Client-side server-SID check on Windows needs a custom connector or direct windows-sys 0.61 (already in the lock); decide in the spike.
- Go: x/sys v0.48.0 has flock, SO_PEERCRED, LockFileEx and the pipe peer calls, but go-winio v0.6.4 forces v0.49.0 (the spike and dependency audit; the only module move). Windows pipe listener: go-winio v0.6.4 is the one new Go dependency (licence and FIRST_PIPE_INSTANCE/REJECT_REMOTE_CLIENTS support unverified; the spike decides, fallback is x/sys). hyperlocal and interprocess not recommended. No advisories found for any of these (GitHub API only; CI cargo audit and govulncheck stay the authority). Project licence is GPL-3.0.

### Conflicts to resolve in the design
- C1 CLAUDE.md says the CLI writes the DB directly with the daemon up; the design forbids it. Update CLAUDE.md in step 4.
- C2 AppImage and agent-only installs ship separately, so forced sync must work across two signing channels.
- C3 "one updates, the other follows" applies to the local pair only; remote PCs tolerate skew.
- C4 offline commands (restore, selfcheck, downgrade, rollback-data, schema-info, import) have no desktop path: owner chooses whether the desktop exposes them.
- C5 socket path: per data dir under $XDG_RUNTIME_DIR with a hash of the data dir (reconciles both reviews); C6 break-glass writes only via --offline under the lock.
- The reviews cite agent/internal/next/upgrade/apply.go, which does not exist at that path; find the real apply code before step 1.

## Owner decisions, round 2 (2026-11-23)
- SR-7 decided: only the PC approves pairings and mints codes (local-owner only). The phone and web approve/mint routes (routes.go:141-144) are removed or made local-owner only, with their openapi edits.
- Pairing flow: (1) QR on the PC screen carries a one-time secret, so a phone that scans it is pre-authorised; (2) a phone that only has the IP (local or global) shows a code on its own screen, and the user types that code on the PC, which proves someone is at the desk. Replaces the current "match code shown on the PC" prompt. New grants stay browse-only. Needs a security review of the code length, expiry, attempt limit and the existing 3-slot pending queue.
- Restore, downgrade, selfcheck, rollback-data, schema-info and import appear in the desktop Settings, each behind a confirmation click (answers C4). They run through the daemon-stopped path under the lock, driven by the desktop via the local socket/launcher.
[AMENDED by FR-13] - D2 explained and pending confirmation: update and adduser are exposed only on the local socket, not over HTTPS.
[SUPERSEDED by FR-12] - Forced update decided by the planner: on a local mismatch the desktop refuses local operations and offers one "Update" action; it installs the newest signed release (agent through the signed manifest, desktop through its signed SHA256SUMS), never a downgrade, then retries. It starts on a confirmation click (not silently, so an update never interrupts a transfer or a restore). If either side cannot update itself (AppImage or agent-only install), it shows the exact manual step. Revoke, remove, reject and read-only stay available throughout (SR-4).

## Pairing-flow security review (security-engineer, 2026-11-23)
- Typed code = the existing `SAS()` (agent/internal/next/pairing/request.go:58): 8 digits (~26.6 bits), HMAC keyed by the TLS fingerprint the phone observed, with a nonce committed before the request id is issued. The phone never sends it; the agent recomputes at typing time and compares in constant time. Never persist or log it. Verified on the phone side: mobile/src/features/pairing/pairingService.ts:258,315 and matchCode.ts:12-13 key it by the handshake-observed leaf hash (PinnedHttp.kt:60), not by the JSON certFingerprint (agentClient.ts:491-499 drops it), so a TLS-terminating relay shows a different code.
- SR-9 (S1) Pending-queue flooding: the 3-slot cap is global and the per-IP cap counts only committed requests (pairing_write.go:582-604), keyed by raw IP (middleware.go:206). Key by /64, 1 pending request per source, global cap about 64, evict the oldest from the busiest source; drop the per-request prompt (the typed code selects the request).
- SR-10 Expiry is the request's 2 minutes (a minted QR: 5 minutes), single use; 5 typed mismatches per pending request, then that request closes (never the QR; FR-16); keep 6 requests/min per /64 and 24 global.
- SR-11 (S4) QR minted on the PC: lifetime at most 5 minutes, one live QR, invalidated when the dialog closes (today default 60 min, max 30 days: service.go:44-45).
[DECIDED: FR-16 ports a new lockout to agent-next and drops the legacy one] - SR-12 (S5) The pair.locked lockout in CLAUDE.md exists only in the legacy internal/server/pair.go:120-155; agent-next has 10/min per source and 40 global with no lockout (ratelimit limiter.go:108-118). OWNER DECISION: port the lockout or correct CLAUDE.md.
- SR-13 (S6) Audit: pair.request (IP), pair.approve (local uid, request id, device key fingerprint), pair.code_mismatch (count only), pair.busy, pair.qr_minted/spent/invalid; no row holds a code.
- Negative tests: relay with another fingerprint never matches; a code typed against another request does not approve; typed code over HTTPS or by a non-owner uid refused; expired, second approve and reused QR fail; /64 rotation does not bypass the cap; audit rows hold no code.
- Not analysed: the QR path's fingerprint source on the phone (pairingService.ts:70).

## Owner decisions, round 3 (2026-11-23)
[ANSWERED by FR-13 and SR-16] - D2 decided (owner's words: people can connect from the outside IF the centralized server option is enabled, so a single server handles all the logins; it is an option in the Settings only). Recorded reading: the default stays closed (no remote account creation or login over HTTPS). An "account server" option, off by default, is switched on only in desktop Settings (local-owner, audited); when on, this PC acts as the single login server (account-server phase 1, bd rfe-7np) and remote clients log in and register against it from outside. `update` stays local-owner only in every mode (SR-3, SR-6). Open question for the owner: does adduser over HTTPS count as part of the account server (yes in this reading), and is the option per PC or does one PC serve other PCs' logins?

Round 4 owner decisions and the consolidated requirements are in docs/requirements-one-core.md ("Round 4"). The pairing-review findings S1-S6 and the round-3 security check (lock-state overflow, account-lockout and audit-flood, Windows pipe pitfalls, compatibility floor) are folded into FR-12..FR-20.

## Agent decisions on the open owner questions (2026-11-24)

The owner asked for recommendations, not opinions. Each line is the decision taken, the reason, and the change it needs. The owner can still overrule any of them.

- **S1, pending-queue flooding (SR-9, FR-18):** accept pairing requests only while a PC pairing dialog or the `pair` command is open; closed otherwise (refused with 409 PAIRING_CLOSED, before the proof is checked; built in the commit after fe998484). Then FR-18 applies as written (one pending request per source, /64 keying, cap 64, 60 s protection). Reason: with no open dialog no request can be legitimate, so the flood has nothing to fill. Change: rfe-6rgz.10.
- **FR-17, QR end by caller:** a DELETE on the QR route ends the QR at once; it is local-owner only. Command exit and the 5-minute limit also end it. Reason: the owner can always end a QR, and an anonymous caller cannot. Change: protocol/openapi.yaml with rfe-6rgz.10.
- **426 CLIENT_TOO_OLD:** keep 426 with the code CLIENT_TOO_OLD, and name the side to update in the body. It is returned only when a floor above 1 is raised (FR-12). Already in protocol/openapi.yaml:14 and agent/internal/next/api/middleware.go:219; no change needed.
- **Audit action names (corrected 2026-11-24 after a code check):** the code already uses both styles and they stay: dotted pair.locked, pair.lock_cleared, pair.lock_overflow, pair.lock_reset, pair.code_mismatch, pair.qr_closed, pair.qr_spent; underscored pair_request_approved, pair_request_rejected, pairing_code_minted. Do not add parallel names for the same events. The first draft (pair.request, pair.approve) was wrong. No row holds a code, token or password. Change: none.
- **oasdiff pin (FR-19), status:** oasdiff v1.39.0, linux_amd64.tar.gz, sha256 71a85930728f367a2086077b7ae1411319421549d18473a3e8258b6451520433. The checksum matches the release's checksums.txt (fetched 2026-11-24). Caveat: that file comes from the same release, so it proves the download, not the publisher. Change: .github/workflows/compat.yml with rfe-6rgz.11.
- **X-RFE-Client-Api header:** send it from every client now (CLI, desktop, phone). A request without it counts as the oldest client and is refused only once a floor above 1 is raised. Reason: the header has to be in the field before any floor change, or that change refuses the clients that never sent it. Change: rfe-6rgz.11.
- **FR-20, successful logins:** every password check counts toward the 2-second per-account slot, including successful logins. A successful login does not count toward the 30-failure lock. Reason: otherwise the 1800-an-hour ceiling does not hold. Change: rfe-6rgz.12.
- **Central server, FR-13 (rfe-6rgz.9): deferred.** Decision: this epic does not build the central server. The requirements say it needs its own requirements and a security-engineer review before any code (requirements-one-core.md:173). The text of OQ1-4 and OQ7 is not in bd, the design doc or the requirements doc, so no answers are recorded here. The account options ship off. Reopen when the owner supplies the questions.
- **CLAUDE.md pair -json QR rule and FR-15 go.sum note (rfe-6rgz.12):** done. Both are in CLAUDE.md: the go.sum note under Dependency notes, the pair -json rule after the pair command.
