# Architecture

## Overview

Two components plus a shared contract:

- **`mobile/`** — React Native (Expo) Android app. All UI + client orchestration.
- **`agent/`** — Go host service on each Windows/macOS/Linux computer. Owns filesystem access, the
  transfer engine, search, thumbnails, settings, and the device/token store.
- **`agent-rs/`** — Rust sidecars the Go agent starts as child processes: `rfe-indexd` (search index, recents,
  live updates) and `rfe-thumbd` (sandboxed thumbnails). Go stays the shell and falls back to its own code.
- **`protocol/openapi.yaml`** — the REST contract both sides follow (source of truth).

The app talks to the agent over **HTTPS (HTTP/2) + TLS**. On a local network it can connect by
IP or hostname without a VPN. **Tailscale is optional** and provides a private remote route when
installed on both devices; without it, remote access requires another routable path. The agent
advertises `_rfe._tcp` over mDNS/DNS-SD, and Android can browse for IPv4 candidates from the
Add computer screen. QR pairing and manual addresses remain available. Discovery only supplies
an address; the user still verifies the TLS fingerprint independently and enters a pairing code.
The app can save a direct HTTPS hostname or IP as a final connection fallback. The PC owner must
configure DNS, router NAT, and firewall access; the app does not modify network settings. The
project currently has **no cloud relay or cloud database**.

## Key decisions

| Area | Decision |
|------|----------|
| Mobile framework | React Native (Expo, Expo Router, TypeScript) + a Kotlin Expo module |
| Backend | Custom Go host agent — single static binary, runs as a service |
| Connection routes | LAN, optional Tailscale, then a user-configured direct HTTPS address; no built-in relay |
| Agent discovery | Agent-side `_rfe._tcp` advertisement; Android app performs an explicit, bounded mDNS scan and lists IPv4 candidates |
| Transport security | TLS with a self-signed cert; enrollment pins a SHA-256 fingerprint obtained out of band |
| Pin storage | `HostStore` Keychain/Keystore secure storage is authoritative; the SharedPreferences copy is not a trust source |
| Storage | SQLite on the agent; app metadata locally and tokens/pins in Keychain/Keystore secure storage |
| Browser authentication | Embedded web companion uses a Secure, HttpOnly, SameSite=Strict session cookie and same-origin request checks; it does not store its bearer token in Web Storage |
| Host app launch | Current-user registrations: Windows AppsFolder, Linux XDG desktop, and macOS standard `.app` folders; per-device grants default off; launch by opaque ID only |

## Security model (summary)

1. TLS is used for all app-agent API traffic. New pairing requires a fingerprint from a trusted
   independent source (for example, the intended host's local display or console); the app checks
   the pin before sending pairing codes, passwords, or authenticated request data. Tailscale may
   add a private network route, but certificate pinning is independent of it. Direct HTTPS still
   uses the same pin; a TLS-terminating proxy with a different certificate is not supported.
2. Paired-device fingerprints and bearer tokens are stored in Keychain/Keystore secure storage.
   The secure-store fingerprint is authoritative; a missing or invalid value fails closed and is
   never recovered from the legacy SharedPreferences host record.
3. Device pairing (via `rfe pair`, QR or manual entry) issues a revocable bearer token.
   Per-agent authorization includes a root-path jail, optional read-only mode, device
   revocation/removal, and `/pair` rate limiting (10/min). Browse, download, upload, modify,
   delete, and share are independent per-device file-action grants. Existing devices retain
   their prior access during migration; new code-paired devices start browse-only; devices
   authenticated by the account password retain full file access. Owner provenance bypasses
   per-device file grants, while configured roots, global and per-device read-only, per-device
   jail, and the global share switch remain in force. App-catalog viewing and app launching
   remain separate per-device grants, default off; admin provenance does not bypass them.
   A new agent database is restricted to a dedicated `RFE Files` folder under the signed-in
   user's home by default; an empty global root list is an explicit unrestricted-access setting.
   Existing saved root policies are preserved during upgrades.
4. Strict path normalization + rooted filesystem operations enforce configured and per-device
   jails against traversal and symlink escape during file access. This does not fence mount points,
   Linux bind mounts, `/proc` special files, or Unix device files inside an allowed root; see the
   route/security matrix for platform verification limits. The mobile Files tab reads the
   authenticated `/settings` response to show the caller's effective roots. It opens restricted
   hosts at one of those roots and clamps bookmark navigation to the selected root, rather than
   attempting to list `/` outside the jail.
5. The app catalog shows visible user-facing entries from the agent's current-user OS catalogs.
   Each item carries a `launchable` flag; unsupported entries remain visible with Run disabled.
   Launch accepts only an opaque ID, re-resolves it before launch, rejects non-launchable items,
   does not accept client paths/commands/arguments, checks for an interactive desktop session,
   applies rate/concurrency limits, and audits the result. Catalog support is Windows AppsFolder,
   Linux XDG desktop entries, and macOS `.app` bundles in standard application folders; this is not
   an inventory of arbitrary executables or every installed package. macOS aliases and apps outside
   those folders are not included.

The agent has a persistent SQLite audit trail for account, device, share-link, app-launch, and
restart events (including pair/register/login, device changes, share creation/revocation, app
launch outcomes, and agent restart). The audit endpoint is admin-only. File operations are
deliberately not recorded in that trail.

The embedded browser companion receives its device credential in a `/v1`-scoped HttpOnly
session cookie rather than JavaScript-readable storage. It adds a custom request header, and
cookie authentication checks same-origin Fetch Metadata and any supplied `Origin`. Sign-out
clears this browser cookie but leaves the device paired; revocation remains an explicit device
management action. HttpOnly limits credential extraction by page scripts but cannot stop a live
same-origin script compromise from issuing requests, so the CSP and escaped React rendering are
still important controls. The browser's Ed25519 private key is stored as a non-extractable
IndexedDB `CryptoKey`, with an automatic one-time migration from the earlier localStorage format.
API responses use `Cache-Control: no-store` by default; thumbnails retain their explicit private
cache policy.

For the full route-by-route authentication and authorization inventory, including explicit gaps,
see [`security-route-matrix.md`](security-route-matrix.md). The current device model provides
administrator provenance, a per-device path jail, a read-only switch, separate app-view/app-
launch grants, and independent per-device browse, download, upload, modify, delete, and share
grants. New-file transfers require `upload`; small content writes and transfer sessions that
request overwrite require `modify`. Overwrite permission is re-checked for every chunk and at
upload completion.

## Transfers (the core engineering)

- **Upload:** resumable chunked sessions. Per-chunk + whole-file SHA-256; received-chunk bitmap in
  SQLite for resume. Server completion streams the verified open temp file through the current
  request's rooted filesystem operations into the destination. Overwrite uses a same-directory
  atomic rename; overwrite=false uses hard-link publication where available, with a rooted
  `O_EXCL` copy fallback on filesystems that do not support hard links. That fallback can expose
  partial content while copying, but never replaces an existing file. Chunks can upload in parallel.
- **Download:** HTTP Range requests; resume from last offset; optional parallel ranges.

See `../protocol/openapi.yaml` for the full API surface.

---

# Code map (living)

> **Purpose: read this instead of fan-out grepping.** It maps every file to its one
> responsibility so a session — or a dispatched sub-agent — jumps straight to the right file.
> **Keep it current:** when you add/move/split a file, update its row in the same commit.
> Line counts are rough size hints, not exact.

## App: `mobile/`

React Native (Expo, Expo Router, TypeScript), Android only. Routes live in `mobile/src/app/`; everything else is
outside it:

| Area | Where | Responsibility |
|------|-------|----------------|
| core | `src/core/{api,security,storage,models}` | The one pinned agent client (`api/agentClient.ts`), TLS pin and token storage, models, legacy Flutter data import (`storage/legacyImport.ts`). |
| design | `src/design/` | Lumen tokens and shared components. |
| features | `src/features/<name>/` | One folder per screen or domain: hosts, pairing, explorer, transfers, preview, search, settings, photoBackup, update, and so on. |
| state | `src/state/` | App state stores. |
| i18n | `src/i18n/` | Strings (`en.json`). |
| native | `mobile/modules/rfe-transport/` | Kotlin Expo module: pinned-TLS transport, uploads, MediaStore, FileProvider, package installer. |
| config | `mobile/plugins/withRfeAndroid.js`, `app.json` | Config plugin for the generated `android/` project (never committed). |

Port notes and gaps: `docs/rn-migration/ledger.md`. The old Flutter source is in git history at tag `v1.42.5`.

## Agent — `agent/`

| Package / file | Responsibility |
|----------------|----------------|
| `cmd/agent/main.go` | Daemon dispatcher + `runServe`; `defaultDataDir()` (`-data` > `$RFE_DATA_DIR` > `~/.rfe`). |
| `cmd/rfe-launcher/` | Stable launcher (stdlib + internal/launcher, no SQLite): runs the version named in `state.json`, exit code 75 = restart into pending; `bundle` subcommand builds a version dir. |
| `cmd/rfe-sign/` | Signs an update manifest (`manifest.json` + `.sig`, Ed25519; `-genkey` makes a key). Public keys live in `tools/update-keys.env`; `tools/package-agent.sh` bakes them into the agent. |
| `cmd/agent/install_launcher.go` | `rfe install -launcher`: copies the launcher and builds the bundle in `~/.rfe-app`, then registers the launcher with the OS supervisor. |
| `internal/backup` (`PruneOffsite`) | Keeps the newest 14 off-device copies. Status for `GET /v1/system/backups` (old agent and agent-next `daemon/backups.go`); shown in the desktop app at Settings → Troubleshooting → Backup status (`desktop/src-tauri/src/backups.rs`). |
| `internal/launcher/` | `state.json` state machine (atomic writes, `.bak`), lock file, health monitor (120 s start, 10 min probation, TLS fingerprint probe), rollback. |
| `internal/bundle/` | Release bundle `manifest.json` (file hashes): Build, Verify, VerifyFile. |
| `internal/hostupdate/` | Ed25519-signed release manifest (primary + spare key, injected at build), native-arch pick, disk check, download, safe extract, staging into `versions/`. |
| `internal/upgrade/` | Apply (snapshot, set pending, exit 75), Downgrade, RestoreSnapshot, snapshot trial; `health/` heartbeat protocol. |
| `internal/backup/` | Snapshot (VACUUM INTO), archive + manifest, Verify, Restore into a new dir, Prune, scheduler, encrypted off-device copy, `backup-status.json`; served at `GET` and `POST /v1/system/backups`, local-owner only (the local socket; not served over HTTPS). |
| `cmd/agent/admin.go` | Admin CLI subcommands: `pair`, `devices`, `revoke`, `remove`, `status`. |
| `cmd/agent/install{,_darwin,_linux,_windows}.go` | `install`/`uninstall` CLI: registers the agent as an auto-start service (systemd --user / launchd / a Windows equivalent) — no root/admin required. |
| `internal/server/server.go` | chi router wiring — where every route is mounted. |
| `internal/server/auth.go` | Bearer-token auth middleware + per-device authorization. |
| `internal/server/login.go` | Username/password login — a second way (besides `/v1/pair`) to obtain a device token. |
| `internal/server/register.go` | Account registration; self-gated since it's reachable before any account exists. |
| `internal/server/challenge.go` | Nonce mint/verify for device-signature proof-of-possession (pairs with `security/device_identity.go`). Accepts the certificate-bound v2 proof (`security.DeviceProofMessageV2`) and, for older clients, a bare-nonce signature. |
| `internal/server/fshandlers.go` | List/read/create/delete/move/rename file endpoints. |
| `internal/server/archive_handler.go` | Compress/extract endpoints (fronts `fsops/archive.go`). |
| `internal/server/chmod_handler.go` | chmod endpoint. |
| `internal/server/dupfinder_handler.go` | Batch-checksum endpoint backing the app's duplicate finder. |
| `internal/server/usage.go`, `internal/next/files/fsextra_usage.go` | `GET /v1/fs/usage`: per-child sizes under a folder, largest first, 2 scans at once, time-budgeted (mobile: `StorageUsageScreen`). |
| `internal/server/recent.go` | Recent-files endpoint — jail-scoped live recursive walks with a five-second cache for complete results, not a persistent index. |
| `internal/server/transferhandlers.go` | Upload-session + chunk PUT + download-range endpoints. |
| `internal/server/search.go` | Search endpoint (indexed fast path, bounded recursive fallback before the first build). |
| `internal/server/search_noindex.go`, `search_scope.go` | Search backend when there is no sidecar (live walks) and the root-scope helpers; the in-process index was retired in favour of `rfe-indexd`. |
| `internal/server/thumb.go` | Thumbnail endpoint. |
| `internal/server/settings_handlers.go` | Live-mutable agent settings endpoints. |
| `internal/server/apps_handlers.go` + `apps_{linux,windows,darwin,other}.go` | Per-device app catalog/launch routes and OS-specific current-user app inventory/launch adapters. |
| `internal/server/update_handlers.go` | `/v1/app/latest` + `/v1/app/download` (serves APKs from `updates/`). |
| `internal/server/pair.go` | Pairing endpoint (consumes a DB code, issues a token). |
| `internal/server/stream_hls.go` (+ `stream_input_*.go`) | `GET /v1/stream`: ffmpeg HLS fMP4 transcode (480p-2160p), max 3 sessions, 501 `TRANSCODE_UNAVAILABLE` without ffmpeg. |
| `internal/server/events.go`, `internal/events/` | `GET /v1/events` SSE hub (heartbeat, 64-subscriber cap); the desktop (`desktop/src-tauri/src/events.rs`), the web companion (`webui/web/src/lib/events.ts`) and the mobile explorer (`mobile/src/core/agentEvents.ts` over `EventStream.kt`) subscribe. |
| `internal/server/accounts.go`, `internal/store/accountserver.go`, `federated_session.go` | Optional account server: signed login assertions, pinned trust, 24h federated sessions, `rfe accounts ...` (design: `docs/account-server-design.md`). Account server PUT and DELETE are local-owner only. The account options `addCentral` and `hostCentral` (FR-13) are off by default and switched only on the local socket; while both are off, `/login`, `/register`, the accounts assertion, `GET /accounts/key` and `POST /users` are not served over HTTPS, and `/system/update` is never on the HTTPS router. |
| `mobile/src/features/pairing/AccountServerForm.tsx`, `app/pair/account-server.tsx` | Mobile "Sign in with account server". |
| `mobile/src/features/preview/videoQuality.ts`, `hlsStream.ts` | Video quality selector and HLS URL builder. |
| `internal/server/ratelimit.go` | Pairing, app-catalog, and app-launch rate limiters. |
| `internal/server/share_handlers.go` | One-time share-link mint/serve/revoke/list — see `docs/r1-share-link-threat-model.md`. |
| `internal/server/status_handlers.go` + `status_disk_{unix,windows}.go` | `/v1/health`/status endpoint, incl. OS-specific disk-space lookup. |
| `internal/server/metrics_{linux,other}.go` | CPU/RAM for `/metrics` — read from `/proc` on Linux, zero on other OSes. |
| `internal/server/agent_control.go` + `agent_control_{linux,other}.go` | `/agent/restart` handler; OS-specific process restart. |
| `internal/server/throughput.go` | Process-lifetime cumulative rx/tx byte counters exposed via metrics. |
| `internal/server/wol_handler.go` | Wake-on-LAN send endpoint. |
| `internal/server/webdata_handlers.go` | List endpoints (+ user removal) backing the web companion's Transfers/Users/Logs pages. |
| `internal/fsops/fsops.go` | Core listing + file ops, implemented through `jail.go`'s request-scoped rooted paths and open handles. |
| `internal/fsops/jail.go` | **Path jail + rooted operations** (normalization, symlink defense, descriptor-relative access) — opens the active root and confines server filesystem operations to it. `Resolve` remains a path validation API, not a race-resistant handle. |
| `internal/fsops/archive.go` | Compress (zip) / Extract (zip, tar.gz), both routed through `Resolve`. |
| `internal/fsops/trash.go` | Move-to-trash / restore, XDG Trash-layout (`files/` + `info/*.trashinfo`). |
| `internal/fsops/{drives_*,birthtime_*}.go` | OS-specific drive enumeration + file birthtime. |
| `internal/transfer/transfer.go` | **Resumable chunked transfer engine** — SHA-256, received-chunk bitmap, and server-supplied publication callback. Its legacy direct API remains for package callers; server writes publish through rooted `fsops`. |
| `internal/transfer/throttle.go` | Rate-limited `io.ReadSeeker` wrapper for bandwidth-capped transfers. |
| `internal/thumbs/thumbs.go` | Thumbnail generation. |
| `internal/pairing/pairing.go` | DB-backed pairing codes (`Mint`/`Consume`). |
| `internal/security/tls.go` | Self-signed cert generation + SHA-256 fingerprint. |
| `internal/security/device_identity.go` | Per-device Ed25519 identity keypair, generated on first use (pairs with `server/challenge.go`). |
| `internal/security/password.go` | bcrypt password hashing for account login (bearer tokens elsewhere use SHA-256 — different threat model). |
| `internal/settings/settings.go` | Agent settings model + load/save. |
| `internal/store/store.go` | SQLite store: devices, tokens, pairing codes, transfer bitmaps. Busy-timeout DSN for daemon+CLI concurrency. |
| `internal/updates/updates.go` | Update-channel management (the `updates/` dir). |
| `internal/netinfo/netinfo.go` | LAN + Tailscale address detection. |
| `internal/mdns/mdns.go` | Agent-side mDNS/DNS-SD advertisement (`_rfe._tcp`) consumed by Android's explicit local-network discovery scan. |
| `internal/webui/` (`webui.go`, `web/`, `dist/`) | Browser-based web companion (control/status/settings/file-browsing), embedded static bundle served at `/`. The Vite + React + TypeScript source lives in `web/`; run `npm run build` there to generate `dist/`, which Go embeds into the agent binary. Edit `web/src/` and rebuild; treat `dist/` as generated output. |
| `internal/next/rootfs/` | Symlink-safe filesystem layer: a `Set` of allowed folders held as `os.Root` handles, with a protected data folder, a per-device jail and read-only mode. |
| `internal/next/files/` | File service over a `rootfs.Set`: list, metadata, checksums, write, rename, copy, move, permanent delete, compress/extract, trash and drive list. |
| `internal/next/transfer/` | Resumable chunked upload engine: sessions with declared size, chunk size and whole-file SHA-256; chunks in any order; atomic publish through the file service. Uploads only; downloads are `GET /content` in the api package (HTTP Range). |
| `internal/localapi/` | Local API listener: Unix socket `<data dir>/local/api.sock` (dir 0700, socket 0600, atomic bind under the data lock). Accepts only the daemon's own OS user (SO_PEERCRED); the connection carries a `Peer`, which `internal/next/api` turns into the `local-owner` principal (admin, no jail, roots and read-only apply; keyed `local:<uid>` in limiter and audit). Windows pipe is rfe-6rgz.13. |
| `internal/next/store/` | v3 SQLite database (`agent-v3.db`): accounts, devices, share links, upload sessions, audit log, settings. Tokens stored only as SHA-256 hashes; SQL only. |
| `internal/next/legacyimport/` | One-time import of an old `agent.db` (PRAGMA `user_version` 0 to 9) into `agent-v3.db`: snapshot, convert, verify, fsync, then rename. The old file is never written. |
| `internal/next/settings/` | Owner settings (roots, read-only, display name, share switch, photo-backup destination, bandwidth limits) in the v3 settings table; validated, then written in one transaction. |
| `internal/next/audit/` | Trail of account, device and share events (file operations are deliberately not recorded); keeps the newest `Retention` entries. |
| `internal/next/share/` | Share links: one file per link, token stored as a SHA-256 hash; a fetch re-checks that the minting device still exists, is not revoked and still holds its grants. |
| `internal/next/search/` | Name and content search below a `rootfs.Set`: a live walk (default and oracle), an optional rfe-indexd Indexer seam for the first page, and cursor paging in depth-first order. |
| `internal/next/thumbs/` | Thumbnail service: reads sources through a `rootfs.Set`, keeps a bounded on-disk cache keyed by path, size, mtime and device/inode; pure-Go renderer by default, with the rfe-thumbd sidecar optionally in front. |
| `internal/next/system/` | Health, status and metrics service with no HTTP; every data source is injected behind an interface. |
| `internal/next/pairing/` | Pairing (one-time code or approve-on-PC), registration, login and revocable device bearer tokens; code and approval devices start browse-only. |
| `internal/next/apps/` | Installed-apps list and launch: an app is named only by an opaque id, resolved against a fresh listing; only the host's fixed launcher programs run. |
| `internal/next/authz/` | Pure device-capability decisions over values (no DB, filesystem or clock), reproducing the old agent's rules. |
| `internal/next/api/` | The agent-next HTTP server: route table (authentication and authorization per route), handlers for every route in `protocol/openapi.yaml` (no route answers 501), the domain-error to status/code map, bandwidth throttling of content and chunk bodies. |
| `internal/next/hostops/` | Host operations behind `/logs`, `/agent/restart`, `/wol` and `/app/latest`, `/app/download`; restart, log source and WoL sender are injectable. |
| `internal/next/daemon/` | Wiring: builds every agent-next service, production adapters, sidecar supervisor, web companion, legacy import (`import --check`). `cmd/agent-next` is its entry point. |

agent-next (`agent/internal/next/`) is the parallel rewrite of the backend; the old agent (`agent/internal/server` and the rest of the tree above) stays the oracle only for pairing, TOFU, auth, jail and transfer integrity until cutover (`agent/internal/conformance`); intentional differences are listed in `docs/agent-next-differences.md`.

### Rust sidecars — `agent-rs/`

Protocol (frames, ops, sandbox): `protocol/sidecar.md`. Go authorizes everything; a sidecar only does heavy work
and every path it returns is re-checked against the jail.

| Path | Responsibility |
|------|----------------|
| `agent-rs/crates/rfe-proto` | Frame codec, hello, error codes, `release_version` (build-time `RFE_RELEASE_VERSION`). |
| `agent-rs/crates/rfe-indexd` | Rooted parallel walk, chunked index, ordered query scan, recents, notify watcher + debounced applier. |
| `agent-rs/crates/rfe-thumbd` | JPEG/PNG/GIF/WebP decode with limits, EXIF orientation, resize, JPEG encode; seccomp (Linux) / job object (Windows). |
| `agent/internal/sidecar/` | Go client (multiplexed calls, cancel) and supervisor (backoff, breaker, ping). |
| `agent/internal/server/sidecar_index.go` | Index backend over rfe-indexd, recents walker, thumbnail hookup. |
| `agent/internal/server/sidecar_locate.go` | Finds sidecars, verifies `rfe-sidecars.txt` (sha256 + version), `RFE_SIDECARS` switch, status report. |
| `agent/internal/thumbs/remote.go` | `Remote` interface and sidecar renderer with Go fallback. |
| `tools/package-agent.sh` | Builds the agent and archives it with the sidecars and manifest (used by `host-release.yml`). |

## Test → source map

Go tests sit beside their package (`*_test.go`), so a changed Go file maps to `go test` on its
own directory. For `mobile/`, run the affected jest files (`npx jest <path>`); trust CI for the rest. A change to `protocol/openapi.yaml` is
treated as affecting **both** sides.
