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
