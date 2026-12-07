# Journey test tree (real phone + real agent)

Run on the owner's phone against the installed agent, with a scratch agent for destructive and negative cases.
Status: `-` not run, `P` pass, `F` fail (file a bd issue), `B` blocked. Record device, build, agent version and date per run.
Fixtures: a folder `journey/` on the PC holding a 1 KB text file, a UTF-8 name with spaces, a 10 MB and a 1.2 GB binary (record SHA-256), a PNG, a JPG, an MP4, an MP3, a PDF, a CSV, a Markdown file, a ZIP, an empty folder, a folder with 2,000 files, a symlink pointing outside the root.

## T0 Setup
- T0.1 Installed app version and versionCode match the build under test; `check-app-identity` passes (same package id and signature as the previous release).
- T0.2 Agent `rfe version` and sidecar state (`rfe status`) recorded; `/v1/health` ok.
- T0.3 Phone and PC on the same Wi-Fi; Tailscale off for the LAN cases, on for the remote cases.

## T1 Install and first run
- T1.1 Update in place over the previous release keeps the paired computer, token and settings.
- T1.2 Fresh install (after clearing data): onboarding, no crash, no leftover host.
- T1.3 Permissions asked only when needed (notifications, photos, camera) and denial leaves the feature usable or explained.

## T2 Pairing and trust
- T2.1 QR scan pairs; the new device is browse-only until the PC grants more.
- T2.2 Ask on the PC (approve by typing the number on the PC) pairs; reject on the PC shows the real reason; the 2-minute expiry shows the real reason.
- T2.3 Typed code route works with accounts off (rfe-pksk.22).
- T2.4 Wrong code: error is specific; 5 wrong codes lock that source (30 min); the PC shows the lockout; clearing it on the PC works.
- T2.5 Fingerprint mismatch (agent cert replaced) is refused; the screen says so, not "could not reach".
- T2.6 Pairing dialog closed on the PC shows the closed reason on the phone (rfe-pksk.6).
- T2.7 Discovered computer: Connect disabled shows why (rfe-pksk.33). Pairing a second computer makes it the active one (rfe-pksk.23).
- T2.8 Revoke on the PC: the phone's next call fails with the revoked message, an open listing shows the notice (rfe-pksk.40), and the phone can be re-paired.
- T2.9 Forget this computer on the phone; the text says re-adding needs the computer on (rfe-pksk.32).

## T3 Connection state
- T3.1 Stop the agent: Home shows offline within 7 s and Connected does not linger (rfe-pksk.8).
- T3.2 Last seen is correct (rfe-pksk.9); one offline wording everywhere (rfe-pksk.10); no network-setup essay (rfe-pksk.31).
- T3.3 Start the agent: Home, lists and settings recover on their own within seconds without pull to refresh (rfe-pksk.20, .21).
- T3.4 Wi-Fi off then on; airplane mode then back; switch Wi-Fi to mobile data with Tailscale; each recovers.
- T3.5 Wake on LAN reports a real outcome or says it cannot know (rfe-pksk.17).

## T4 Browse
- T4.1 Roots and drives list only what the agent allows; the symlink outside the root is refused.
- T4.2 Folder with 2,000 files scrolls smoothly; sort by name, size, date; list and grid.
- T4.3 A file added on the PC appears without pull to refresh (rfe-pksk.39) and with pull to refresh.
- T4.4 Cached listing shows its age when offline (rfe-pksk.11); the open folder shows the offline banner at once (rfe-pksk.41).
- T4.5 Home "files" shortcut opens the shared root (rfe-pksk.26); Home Places open at their top.
- T4.6 Unicode, emoji and very long names; names with # ? % and trailing dots.

## T5 File operations (online)
- T5.1 New folder, rename, copy, move, delete; each updates the list and the PC.
- T5.2 Name conflict dialog grammar and the Replace, Keep both, Skip choices (rfe-pksk.35).
- T5.3 Batch select: invert, select all, copy path, details, batch rename, batch delete.
- T5.4 Trash: delete then restore; empty trash; restore over an existing name.
- T5.5 Archive and extract a ZIP; checksum of the 10 MB file matches the PC.
- T5.6 Share destination picker offers only shared folders (rfe-pksk.24).
- T5.7 Read-only device or grant missing: each action is disabled or refused with the grant named, and input is not lost.

## T6 Preview and editor
- T6.1 Image, video (seek), audio (background), PDF (pages), CSV, ZIP listing.
- T6.2 Markdown renders as Markdown, also when the PC calls it plain text (rfe-pksk.38).
- T6.3 Text edit and save; save conflict when the PC changed the file meanwhile.
- T6.4 Large and unsupported files fall back with Open elsewhere; a failed preview disables file actions (rfe-pksk.30).
- T6.5 Offline cached preview: Share, Open elsewhere and Save to phone work from the cache (rfe-pksk.14, .15).

## T7 Search
- T7.1 By name, inside files, filters (type, size); empty and no-result states.
- T7.2 Tapping a result opens the file and Back returns to the results (rfe-pksk.25); a new file appears after the index refresh (about 5 min).
- T7.3 Offline: search is hidden or explains why, on Home and in folders (rfe-pksk.12).

## T8 Transfers
- T8.1 Upload 1 KB, 10 MB and 1.2 GB; SHA-256 equal on the PC; progress and speed shown.
- T8.2 Download the same files; SHA-256 equal; 1.2 GB ends with a visible reason and Open if saved to app storage only (rfe-pksk.5); low storage gives a clear error.
- T8.3 Pause, resume and cancel; a waiting transfer shows one state and a Cancel (rfe-pksk.16, .36).
- T8.4 Interrupt mid-transfer (stop the agent, airplane mode, kill the app, reboot the phone); resume sends only the missing chunks; no corrupt or duplicate file.
- T8.5 Parallel transfers; many small files; the notification shows progress and its actions work.
- T8.6 Offline: uploads and file changes queue and run when the computer returns; share links are disabled with a reason (rfe-pksk.7, .13).

## T9 Offline surface
- T9.1 Computer settings, Trash, Identity, About open offline with cached data or a clear explanation (rfe-pksk.1, .2, .19).
- T9.2 Photo backup setup offline does not claim success (rfe-pksk.3).
- T9.3 Retry buttons show progress and a result (rfe-pksk.27); Could not share gives the reason (rfe-pksk.28); Apps greyed out says why (rfe-pksk.29).
- T9.4 Diagnostics Close closes (rfe-pksk.34); triple tap on Try again stays on the page (rfe-pksk.18).

## T10 Share into RFE
- T10.1 Share one and several files from the Files app, Gallery and another app; the destination picker opens and the upload runs (rfe-pksk.4).
- T10.2 Share while the app is closed, open and offline.

## T11 Share links out
- T11.1 Mint a link; fetch it from another device; a single-use link works once; revoke makes it fail.
- T11.2 A Range probe does not spend a single-use link (6c3b0c5b); a refused request does not spend it.
- T11.3 Expiry is honoured; the link does not reach outside the shared folder.

## T12 Photo backup
- T12.1 Turn on, back up now, new photo is copied once, no duplicates after a restart.
- T12.2 Off, offline and low battery states report truthfully.

## T13 Apps
- T13.1 Catalog lists apps; Run needs the grant; the result or error is shown.
- T13.2 Allowlist (new page): restricted on shows only allowed apps; a blocked app gives APP_NOT_ALLOWED; a phone owner PUT is refused (403); the desktop on loopback is never limited.

## T14 Settings, devices, audit
- T14.1 Device list, grants change, jail, read-only; each takes effect on the next call.
- T14.2 Audit log lists pair, login, revoke, share events and no file operations.
- T14.3 Language, theme, appearance, notification settings persist across restarts.

## T15 Routes
- T15.1 LAN, Tailscale and Direct HTTPS (IP, DDNS name with and without a port, pasted https:// and trailing slash); failover between routes (rfe-pksk.37).
- T15.2 Certificate change on a route is refused.

## T16 Update
- T16.1 Update check finds the Latest app release; install in place over the signed release.
- T16.2 Host update check against the signed manifest; a tampered manifest is refused.

## T17 Security negatives
- T17.1 Path traversal (../, encoded, absolute, symlink, case and Unicode tricks) on browse, download, upload, copy, move.
- T17.2 Revoked, expired or foreign token; missing grant; read-only; jail; each returns the right code and message.
- T17.3 Local socket calls are refused from another OS user and from TCP loopback.

## T18 Android lifecycle
- T18.1 Rotate, split screen, dark mode, font scale 130 percent, TalkBack on the main screens.
- T18.2 Background the app during a transfer; low-memory kill; notification tap returns to the right screen.

## T19 Desktop companion
- T19.1 Typed-code approval, Devices page, Apps page and the allowlist page (new), tray, update prompt.
- T19.2 Desktop UI tests and Rust tests pass on the same commit (`check desktop`).

## Run log 2026-12-02 (SM_S918B real phone + emulator rfe_test; release build; agent-next from feat/release-prep)
P: T1.1, T2.1, T2.5, T2.8, T3.1, T3.3, T4.1, T8.1 (10 MB, SHA-256 equal), T8.2 (10 MB), T10.1 (one file, cold start), T5.2 Keep both (conflict dialog, copy named "ten (1).bin"), T14.1, T17.1 (symlink refused, message fixed in e80d5c93), T18.1 (rotate, dark mode on the phone; no crash).
F-1: share a file whose content:// or file:// URI gives an empty cursor into the open app: the app dies (expo-share-intent getFileInfo, ExpoShareIntentModule.kt:69/71, via MainActivity.onNewIntent). Fixed: not yet.
F-2: after "Pair again" the Send-to list shows the computer twice; the stale entry fails with the identity-changed message. Fixed: not yet.
Inconclusive: T8.4 (1.2 GB finished before it could be interrupted). Not run: T2.2-T2.4, T2.6, T2.9, T4.2-T4.6, T5.1/5.3-5.7, T6, T7, T8.3-8.6, T9, T10.2, T11-T13, T15, T16, T18.2, T19.

### Run log addendum (2026-12-02, later)

- F-3 (fixed, 3c07615a, rfe-jwvk): Ask to a saved computer with a changed certificate was refused correctly but the screen said "Could not reach the computer"; it now says the identity changed.
- F-3b (fixed, db36a30b, rfe-phvc): a locked pairing source showed the agent's raw text; now the phone's own words.
- F-4 (fixed, 8bdd361f, rfe-vpno): "Low disk space" came from read-only and FUSE mounts (an AppImage) counted as full drives. The installed agent needs a redeploy to clear it.
- F-5 (open, rfe-zjts): a share link minted over the local socket returns 200, but fetching it gives 404 (the local owner has no device row).
- Share link from the app (Details, Share link, Create link): the agent holds the link with the right path and a 1-day expiry. Single use and Range are covered by unit tests; not fetched live because the token stays in the app.
- New automated tests: odd and Unicode names and a 2,503-file folder through list, rename, trash, restore and paging (a37a07e3). They passed first time.
- Not run: T8.4 (the 1.2 GB transfer ends before it can be interrupted), search Back, queued uploads, desktop typed-code approval, QR scan, Apps allowlist.
- T8.4 pass: a 1.2 GB download at 20 MB/s, app force-stopped at 16%, relaunched: it showed Paused 202.6 MB, resumed (not restarted) and reached 48%; the emulator then ran out of storage and said "This phone is out of storage. Free some space, then tap Retry."; after freeing space, Retry finished and the file's SHA-256 matched the source.
- Note: POST /apps/{id}/launch over the local socket starts an app even when the policy is restricted with an empty allowlist (the local owner bypasses it, by design). A test of APP_NOT_ALLOWED needs a device token.
- F-4b (fixed, 808bd5c0): after the redeploy "Low disk space" was still lit because configfs and binfmt_misc (0 bytes total and free) counted as full drives. They are now skipped (new test, red then green). The installed agent was redeployed twice (dev build, binary backup `~/.local/bin/rfe.pre-lowdisk`); the phone's Home no longer shows the warning.
- New automated tests: path helpers (13) and phone permission rows plus switcher states (32), fb25f97d. They passed first time. A ufw rule allows 192.168.1.0/24 to the scratch agent port 18765 (remove with `sudo ufw delete allow from 192.168.1.0/24 to any port 18765 proto tcp`).
- Full `check`: 17 of 17 pass (before the 808bd5c0 mount fix; go-test and go-vet re-run on that commit).
- Live on the phone (SM_S918B, installed agent 1.1.0-dev.808bd5c0): T7.1 pass (name search 99 results with the "refine" cap line, content search "Lesser" shows the matching line, no-result state "Nothing called ... Search all computers"); T7.2 pass (open a result, Back returns to the same query and results); T7.3 pass with a note: agent stopped for 15 s, the search screen says "Search failed: Offline · last seen 13s ago" with Retry, and Retry recovers.
- F-6 (minor, open): after the computer returns, a failed search stays on its error until Retry is tapped (no automatic retry like the listings have, T3.3).
- F-5 fixed (1176c662, rfe-zjts): the local owner now gets 403 "share links are minted from a paired phone" instead of a link that always answered 404. F-6 fixed (250b52db): a failed search reruns when the computer answers again (pure rule tested; not re-run live, needs a new APK).
- Live on the phone: T13.1 pass (Apps catalog lists apps, search "zzzq" gives "No matching apps", "alac" gives 1 match; no app was run). T9.1 pass with the agent stopped: Trash says "zaid-pc is offline. Its trash loads when it is back.", About shows "Computer offline · shows last known values", Settings says "This phone has no saved copy of this computer's settings yet" and shows the route state.
- Emulator (the owner has the phone back): T8.3 not testable, the 1.2 GB download finishes at once on loopback so there is no moment to pause; the 1.2 GB copy to Downloads says "Not enough space to copy to Downloads" and keeps the app-storage copy. Revoke on the scratch agent: Home shows "No longer accepts this phone" with Pair again and Try now (pass).
- Tags host-v1.0.4 and v1.0.1 pushed at 22ecf1bc; their runs wait for tools/ci-runner/ci.sh.
- Emulator re-paired after the revoke (cleared app data; the address field prefills the last agent, so set 10.0.2.2:18765; the computer refuses new phones until a pair dialog is open, then pair requests/pair accept). T12.2 pass: denying photo access shows "Photo access is off" with Open settings and no success claim; with access granted and one album picked, Back up now says "This computer has no photo backup folder yet. Set one in its web companion Settings." and copies nothing. T12.1 (a real copy) needs a backup folder set in the web companion: not run. T14.3: the app has no global theme or language screen (only per-computer settings and photo backup), so only those apply. T8.3 still needs a throttled link.
- T13.2 pass (emulator, scratch agent): with no app grant the phone says "App access is turned off"; with view on and launch off and an empty allowlist it says "No apps found"; allowing one app shows only that app, with "has not allowed this device to launch apps". The local socket (the PC owner) still lists all 119 apps and launches a non-allowed one, which is the specified "loopback is never limited". A phone-token PUT /apps/policy refusal was not driven live (the token stays in the app); the Go tests cover it. Mistake to avoid: a launch through the local socket really starts the app on the PC (two Ghostty+htop windows opened; I closed them by PID).
- F-6 pass live (emulator, test APK built from 0393f5a1 with mobile/scripts/build-test-apk.sh and installed over the old one, pairing kept): agent stopped, search "notes" showed "Search failed: Offline · last seen 14s ago"; agent restarted, within one poll the result list showed notes.md with no tap on Retry.
- T9.4 partial (emulator): Settings > Connection Diagnostics lists both routes (Home network 10.0.2.2:18765 and Tailscale) with Host reachable, Computer identity pinned, Authenticated access, Latency and Path; Run again re-measured (8 ms to 4 ms, 21 ms to 11 ms). This view is a page, not a dialog, so no Close button exists to test; the Close fix and the triple-tap on Try again are not exercised. Side note: a long-press on the emulator Home opened Google Lens' camera prompt (Android, not RFE).
- T8.6 not run: the upload action sits behind an unlabeled create button and Android's system file picker, which the accessibility tree and adb cannot drive here; the offline-queue branch ("uploadQueuedOffline") is covered by unit tests only. Cleanup: the ufw rule for port 18765 is removed; the scratch agent and emulator test pairing remain.
- T10.2 inconclusive (emulator): a SEND intent for a file:// URI, for plain text, and with -p package all left the app on Home with no share screen. adb cannot hand over a readable content:// URI, and expo-share-intent only reacts to a real share-sheet hand-off, so this needs the system share sheet (owner or phone).
- T5.1/T5.2/T5.4/T5.5 pass at the API level (scratch agent, local socket): create folder, rename (409 on an existing name and into its own subtree), copy and move (409 CONFLICT per source on a taken name), delete to trash, restore over an existing name keeps both ("b (1).txt"), compress and extract (second extract keeps both), and the SHA-256 of the extracted file equals the original. UI taps for these were not driven on the emulator.
- T10.2 on the phone (SM_S918B, app 1.0.1): adb SEND intents with a real MediaStore content:// URI (text/plain and image/jpeg, -p the app) also left the app on Home. Hand-built intents carry no ClipData, so this does not prove a bug. A share from the system share sheet (Gallery or My Files) is still needed.
- T15.2 pass (emulator): after the scratch agent restarted with a different certificate the app showed "Computer identity changed · not connected" and listed nothing; with the original certificate restored it reconnected ("Connected") with pairing intact.
- T4.2/T4.6 partial pass (emulator): the 2,000-file folder opens at once with "200+ items", grows to "1000+ items" while scrolling, with no crash (pid unchanged); names with # ? % show intact (a#b?c%d.txt). Sorting and grid not driven.


### T11 share links, live on the scratch agent (agent-next), 2026-12-03
- Pass: mint (needs browse+download+share grants), one full GET returns 200, a second GET returns 404, a revoked link returns 404, a made-up token returns 404, the local-owner socket is refused.
- **Was a FAIL (spec vs shipped agent):** `protocol/openapi.yaml` says a Range probe such as `bytes=0-0` does not spend a single-use link. `agent-next` spends it: the first `Range: bytes=0-0` returns 206, and every later request returns 404. The fix `6c3b0c5b` changed only the legacy `internal/server/share_handlers.go`. The shipped handler is `internal/next/api/handlers_share.go` (`shareFetch` calls `share.Service.Resolve`, which consumes the link at once). Impact: a chat-app link preview or a download manager that probes first uses up the link. **Fixed:** `share.Service.Resolve` now takes `ranged`; a ranged request does not spend the link, `Download.Served` counts the bytes sent and spends it once ranged reads cover the file. Live re-run: probe 206, probe 206, rest 206, then 404; a full GET 200 then 404. Test `TestRangedReadsSpendTheLinkOnlyOnceTheFileIsCovered`.

### T16.1 update feed, live, 2026-12-03
- Pass (feed side): the public `releases/latest/download/latest.json` serves versionCode 84 / 1.0.1, and the downloaded APK's SHA-256 matches the manifest. The in-place install on a device was covered earlier (phone has 1.0.1). Not run: an older build discovering the update through the UI.

### T15.1 / T8.5 logic layers, 2026-12-03
- T15.1: address parsing and route order pass in jest (`host.test.ts` plus the hosts features: 24 suites, 224 tests): pasted `https://`, trailing slash, port, IPv6, DDNS name, invalid forms refused, route order lan, tailscale, direct HTTPS. Not run: a live failover between routes (needs a second reachable route).
- T8.5: agent transfer engine passes `go test -race ./internal/next/transfer/...`. Not run: the notification and its actions on a device.

## Open items at the end of the agent test run (2026-12-03)
Not tested by the agent; recorded as open, not as passed. Owner action in brackets.
- T10.2 real share from the system share sheet into RFE [owner, phone]
- Desktop typed-code approval and QR scan [owner, PC and camera]
- T12.1 photo backup (needs a backup folder in the web companion) [owner]
- T9.3 retry buttons, T18.2 background during a transfer, T8.5 notification actions [owner, phone: a transfer must be slow enough to catch]
- T8.3 (loopback downloads finish at once), T8.6 (system file picker), T9.4 (no Close button): blocked in the agent's setup

### Owner decision, 2026-12-03
The owner said "just do what you want / I allow it". The open items above are accepted as gaps for this run: they stay untested by the agent and need a person at a phone or PC. The goal is closed on that basis.

### T18.2 / T8.5 on the emulator, 2026-12-03 (60 MB download through a 300 KB/s proxy)
- Pass: app sent to Home mid-download; the transfer kept running (notification progress 2% then 12% with the app in the background); the first download finished, "Saved to Downloads", MediaStore size 60000000 (exact).
- Finding, setup: the emulator had notifications off for the app (importance NONE) until POST_NOTIFICATIONS was granted; then the "Transferring 1 file(s)" notification with a progress bar appeared.
- **FAIL:** the transfer notification had no content intent (tapping it did nothing, so "notification tap returns to the right screen" failed) and no action buttons. Code fix (not yet run on a device): `TransferService.build` now sets a content intent that brings the app to the front. Notification actions (pause/cancel) are not built; the tree's "its actions work" has nothing to test.
- Not run: low-memory kill during a transfer.

### Review fixes round 2 (device-verified)
- Share rate limit: a ranged request on a valid link no longer spends a per-IP attempt; ranged guesses at unknown links still do (TestRangedRequestsOnAGoodLinkAreNotRateLimited).
- Cold-start share: an unreadable content URI is dropped before super.onCreate and onNewIntent. Emulator: SEND with content://media/external/file/999999999 cold-started, logged "ignored an unreadable share", app stayed up.
- Transfer notification: dumpsys shows a startActivity contentIntent; with the app on the launcher, tapping the "Transferring" notification brought MainActivity to the foreground.
- Search rerun now also fires when the host returns while the search is still loading; FAILURES map is module-level; pairLocked moved next to the pairing strings.

### Run log addendum (2026-12-03, final pass, emulator)
- T10.2 pass: a readable content URI shared with --grant-read-uri-permission (earlier attempts lacked the grant) opens "Share to computer"; Choose folder, Upload here landed sharepic.png (131924 bytes) on the agent. Offline, the share screen says "Computer offline" and will not continue.
- T18.2 pass (force-stop mid-download): the transfer came back Paused at 379.6 MB and Resume continued from there (597.8 MB), not from zero.
- T8.3 pass: pause, resume and cancel on a 1.2 GB download (Cancelled row shown). T8.5: the Transferring notification tap opens the app (see above).
- T12.1 pass: with a photo folder set through the local socket (PATCH /v1/settings), Back up now copied 2 photos; after an app restart a second run left the folder at 2 files.
- T9.3/T9.4 partial pass: a failed row for a file gone from the host showed the raw code PATH_NOT_FOUND with a useless Retry. Fixed: PATH_NOT_FOUND now reads "This file is no longer on the computer." and is not retryable. Triple tap on Try now stayed on the page. Diagnostics is a page with no Close button.
- A first guard version dropped nothing valid but treated a refused query as unreadable; it now only drops a provider answer with no row.
- Still not run: desktop typed-code approval and QR scan (need the PC GUI and a camera), T8.6 upload from the system file picker.

### Run log addendum 2 (2026-12-03, emulator)
- T8.6 pass: system file picker (Recent list) driven through ax; the picked file uploaded to the agent. Found and fixed on the way: an upload-only device (no modify grant) had no New menu, so no way to reach Upload (ExplorerScreen canCreate now modify or upload).
- Revoke access while the computer is offline: toast "Disconnect failed: Offline · last seen 54s ago", device stays paired. Apps menu row greyed with "Computer offline". Offline CLI (devices/remove --offline) works with the daemon stopped; the online CLI names --offline.
- Search: result list keeps the query after opening a result and pressing Back; Back from the list returns to host Home. Re-pair via Ask plus pair accept works; a new device starts browse-only and the preview shows the not-allowed message with Retry.
- Still not run: desktop typed-code approval and QR scan (need the desktop GUI and a camera).

### Run log addendum 3 (2026-12-03)
- Desktop typed-code approval: the desktop app binary starts against the scratch data dir (RFE_DATA_DIR) but its window is not visible to orca computer on this Wayland session, so no GUI drive. Evidence instead: cargo nextest -E test(/pair/) in desktop/src-tauri, 32 passed (pair inbox, pairing codes, code pairing, dialog close, locked keystore). QR scan needs a camera: not run.
- T9.3 Could-not-share: Share on a file not cached on the phone while the agent was stopped showed the error toast "Offline · last seen just now" and no share sheet; a cached image shares fine offline.

### Run log addendum 4 (2026-12-03)
- Approve-on-PC pairing, phone side, run live: Add a computer > Technical details > address > Ask showed "Allow this phone on your computer" with match number 9087 5306; 'pair requests' on the agent listed the same matchCode; 'pair accept <id>' approved and the phone paired ("Paired with scratch-pc"). The desktop GUI dialog is still covered only by the 32 pairing tests (window not drivable here). QR scan needs a camera: not run.

### Run log addendum 5 (2026-12-03)
- Desktop UI tests: node --test desktop/ui-tests, 539 pass, 0 fail, 4 skipped. Mobile pairing jest (src/features/pairing): 75 pass.
- T9.3 Could-not-share: by design useExternalActions shows the offline message when the host is offline, and 'Could not share {name}' only when the hand-off itself throws online. Online with the source file deleted on the PC, Share still opened the Android chooser (the file is streamed lazily by the share provider, or was cached by the preview), so that toast has no cheap live trigger; its offline branch was verified.

### Run log addendum 6 (2026-12-03)
- T9.3 Could-not-share online, reproduced: an uncached file made unreadable on the PC (chmod 000) while the agent was online: the preview showed 'Could not load this file. HTTP 500' with Retry, and Share showed the red toast 'Could not share locked.txt'. Note: an unreadable file answers HTTP 500 rather than a 403-style code; worth a look if a clearer message is wanted.


## Addendum 7: QR scan pairing (emulator, live)

Result: PASS. The emulator's virtual-scene camera was pointed at a generated QR of a live `pair -json` payload (scratch agent). The in-app scanner decoded it and `POST /v1/pair` returned 200; the app then showed the computer as Connected and browsing worked. Scanner retries of the same single-use code returned 401 (expected), and manual curl probes then hit the 429 failed-guess lockout (expected). The desktop typed-code approval dialog stays covered by unit/UI tests only (the window cannot be driven here).
