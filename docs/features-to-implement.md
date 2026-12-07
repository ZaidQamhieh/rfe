# Features to implement

Ideas recorded for later. Nothing here is started.

## Replace the top-right three-dot menu with on-screen buttons

Added 2026-12-03 (owner).

**Problem:** the three dots at the top right look like app settings, and the owner keeps mistaking them for that. What is inside is about the device (the computer), not the app.

**Idea:**
- Move the items inside the three-dot menu out into buttons on the main screen.
- Make the top-right control open app-related things (app settings), not device-related ones.

**Open before design:**
- Which screen's menu: the Computers home, the file explorer, or both (the explorer, dual-pane, transfers and workspaces screens all have an overflow menu).
- List the current menu items per screen, then decide which become buttons and which stay.
- What the top-right control should hold (app settings, and what else).
- Check the Android-first and accessibility rules before moving actions (labels, touch targets).

## Stream audio instead of downloading it first

Added 2026-12-03 (owner).

**Problem:** playing an audio file means the whole file is downloaded to the phone first, then played.

**Idea:**
- Stream the audio from the PC while it plays, lossless (no transcoding, the original bytes).
- Keep a read-ahead buffer so playback rarely stalls waiting for data.

**Also:** show the thumbnail (cover art) of the audio or music file that is playing, in the audio player.

**Open before design:**
- The agent already serves HTTP Range for downloads; check whether the player can read from a range-backed source (seek, resume after a drop) without a new endpoint. Any API change must ship its `protocol/openapi.yaml` edit in the same commit.
- Buffer size and behaviour on a slow or dropped link (pause and rebuffer, reconnect).
- Offline cache: whether a streamed file is kept after playing, and how that fits the existing offline cached preview.
- Large lossless files (FLAC, WAV) over Tailscale or direct HTTPS: measure bitrate against the real link.

## Automatic connection route (local, then VPN, then HTTPS)

Added 2026-12-03 (owner).

**Problem:** the app tells the user to use Tailscale (or another VPN) instead of working out the route itself.

**Idea:** the app detects how it can reach the computer and chooses the route by itself.
- Priority: 1) local network, 2) VPN, 3) HTTPS (the user's direct HTTPS address).
- Probe all routes at the same time, not one after another, so there is no added delay.
- Use the highest-priority route that answers. If only a lower one answers, use that.
- Owner decision: parallel probing, with the priority above deciding the winner.

**Recommended defaults (owner did not answer these; confirm before design):**
- Grace window: when a lower-priority route answers first, wait a short time (about 300 ms) for a higher one before settling, so a fast HTTPS answer does not beat a slightly slower local one.
- Switching: re-probe when the network changes (Wi-Fi to mobile data, VPN on or off) and move transfers to the new route, resuming them.
- VPNs: not Tailscale-only. Any address the PC is reachable on counts as the VPN route; Tailscale is detected automatically when present.
- UI: a small route label (Local / VPN / HTTPS) in the computer's details, and a plain message only when no route answers.

**Constraints to keep:**
- Certificate pinning (TOFU) must hold on every route: the same pinned fingerprint, no trust on first sight of a new address.
- All requests still go through the one pinned agent client (`mobile/src/core/api/agentClient.ts`).
- The QR already carries `address` and `tailscaleAddress`; the direct HTTPS address is user-configured. Check whether the agent needs to advertise more addresses (an `openapi.yaml` change goes in the same commit).
- The offline flag (about 8 s) should count a computer as offline only when every route fails.

## Built-in viewers for PowerPoint, Excel and similar files

Added 2026-12-03 (owner).

**Problem:** opening a pptx, xlsx or similar file should not require the user to open a third-party app.

**Idea:** the app reads these files itself, inside the preview.

**What exists today:** `mobile/src/features/preview/viewers/OfficeViewer.tsx` already gives a read-only text preview of .xlsx (sheet tabs and a table), .pptx (text per slide) and .docx (paragraphs), parsed on the phone from the OOXML bytes. So this entry is about going further, not starting from nothing.

**Open before design (owner to decide):**
- Fidelity: text only (today), or real rendering of slides (layout, images, charts), cell formatting and formulas results, and docx styling and images.
- Formats still missing: the older .ppt, .xls and .doc, plus .odt, .ods and .odp, and .rtf.
- Where it renders: on the phone (no extra work for the PC, works offline, limited fidelity), or on the PC (the agent converts to PDF or images and the app shows those, high fidelity but needs the PC and a converter such as LibreOffice).
- Size limit: `MAX_OFFICE_PREVIEW_BYTES` caps what opens now; decide the limit for large decks and sheets.
- Editing: read-only stays the default unless the owner asks otherwise.

## Zoom in PDFs, documents and text

Added 2026-12-03 (owner).

**Problem:** PDFs, Office documents and text files can't be zoomed to read small words.

**Idea:** pinch and double-tap zoom, with panning while zoomed, in the PDF viewer, the Office viewer (docx, pptx, xlsx) and the text viewer.

**What exists today:** only the image viewer zooms (`mobile/src/features/preview/viewers/ImageViewer.tsx`, logic in `mobile/src/features/preview/zoomGesture.ts`). A search of the PDF, Office and text viewers found no zoom code in them. Reuse `zoomGesture.ts` where it fits.

**Open before design:**
- Text and documents: scale the layout (reflow, re-wrap) or magnify the rendered view; a font-size control may suit text, docx and markdown better than pinch.
- PDF pages: re-render at the zoom level so words stay sharp instead of going blurry.
- The pager (swiping to the next file) must not fight the pan while zoomed; the image viewer already hands over only at 1x.
- Zoom limits, a reset on double-tap, and keeping the zoom level when moving between pages.
- Accessibility: keep it usable with the system font size and touch-target rules.

## Search: tapping a folder opens it

Added 2026-12-03 (owner).

**Problem:** the user searches "study" and taps the folder named study. The app shows the folder's parent with study highlighted, so the user still has to tap it again.

**Idea:** tapping a folder result goes inside that folder. The owner considers this better UX.

**Where it is:** `openSearchResult` in `mobile/src/features/explorer/reveal.ts:22`. A folder result calls `revealInExplorer(router, host, entry.path, rootPath)`, which shows it in the Files tab. A file result opens the preview.

**Open before design:**
- Check `revealInExplorer` to see whether it opens the folder's parent (reveal) or the folder itself, and change it for folders only.
- Back from inside the folder: return to the search results (as a file preview does), not the parent folder.
- Whether a way to see the folder in its parent is still wanted (for example a long-press "Show in folder" action on the result).
- Applies to both search screens: `HostSearchScreen.tsx` and `CrossHostSearchScreen.tsx`; update the tests for both.

## HTML opener: view as a website or as code

Added 2026-12-03 (owner). Recorded as an idea; I read the request as "write it down", not "build it now". Say so if you meant to build it.

**Problem:** .html and .htm files open only as source code. There is no way to see the page as a website.

**Idea:**
- Default: open an HTML file as a rendered site.
- Press and hold on the file to choose "Open as code" instead (or the reverse, if the owner prefers code as the default).

**What exists today:** `mobile/src/features/preview/previewKind.ts` lists `html` and `htm` among the text and code extensions, so they use the text viewer. There is no rendering viewer.

**Open before design (owner to decide):**
- Default: site or code. The owner's wording leans to site by default, with a hold to see code.
- Relative links, CSS, scripts and images: a single HTML file is easy; a page that uses files next to it needs those fetched from the PC through the pinned agent client, or only the single file renders.
- Safety: run in a sandboxed WebView with no access to the app's pinned client, tokens or storage, and with scripts and network requests off unless the owner turns them on. A page from a PC can contain anything.
- Offline: the file's cached copy renders; linked files are missing offline.
- A toggle inside the viewer (Site / Code) so the user can switch without going back.
- A WebView is a native dependency, so it needs a rebuild (`npx expo run:android`); use an Expo module if one fits.

**Decision (owner, 2026-12-03): load on demand in an in-app WebView.**
- The WebView loads the page from a virtual address. In the native module (`mobile/modules/rfe-transport/`), every request the page makes (CSS, images, scripts, linked pages) is intercepted and fetched from the PC through the existing pinned client with the app's token. Relative links resolve on their own and the page never sees the token.
- No new agent endpoint: it uses the normal file download (with Range). The agent's root-path jail and device grants still apply to every request.
- Not chosen: opening in the phone's browser (it rejects the agent's self-signed certificate that only the app pins) and copying the page plus its files first (misses what scripts load, copies more than needed).
- Shares one piece of native code with the audio streaming idea above: "fetch bytes from the PC on demand through the pinned client".
- Needs: a WebView dependency (Expo module if one fits), the Kotlin interception, and a rebuild. Keep the sandbox rules below: no access to app tokens or storage, scripts off by default.
- Not prototyped; the approach is the recommendation, not a tested result.

## Bug: the toast covers the bottom buttons

Found 2026-12-03 (owner report, reproduced on the emulator).

**Repro:** open a file in the preview (for example `one.txt` in the scratch agent) and tap Save to phone. The green "Saved "one.txt"" toast appears exactly over the bottom bar and hides Share, Save to phone and Open elsewhere. It stayed on screen in both screenshots taken 0.5 s and 1.4 s later. The Share action itself opened the Android share sheet normally.

**Cause:** `mobile/src/design/components/Toast.tsx` places the toast at `bottom: insets.bottom + Spacing.md2`, on top of everything, with no knowledge of the bar or tab bar below it. It shows for 4 s (8 s when it has an Undo or Retry button). A toast with a button also takes touches (`pointerEvents: 'auto'`), so it blocks the buttons under it for the full 8 s.

**Fix options (owner to choose):**
- Lift the toast above whatever bottom bar the screen has (the screen reports its bar height to the provider). Recommended: nothing is ever hidden.
- Show the toast at the top of the screen instead.
- Shorten the time, or let a tap or swipe dismiss it. Helps, but still hides the buttons for a moment.

**Test to add:** a toast shown while the preview bar is visible must not overlap the bar's bounds.

## Selection actions: no sideways-scrolling rows at the top

Added 2026-12-03 (owner report, reproduced on the emulator).

**Problem:** hold a file to start multi-select. The bottom bar shows only Download, and the other actions are in a row of chips at the top of the screen (Invert selection, Copy paths, Copy to another computer…, Compare). That row scrolls sideways: the third chip is cut off at the screen edge and "Compare" is not visible until you swipe the row. The top is the hardest place to reach with a thumb on a phone, and a hidden chip is easy to miss.

**Seen:** with two files selected, the first screenshot shows "Invert selection", "Copy paths" and a cut-off "Copy t…". After swiping the row, "Copy to another computer…" and "Compare" appear.

**Idea:** show all the selection actions in one place the thumb reaches, without sideways scrolling. Options for the owner to choose:
- Put every action in the bottom bar, with the less common ones in a "More" sheet that slides up (a list, not a sideways row). Recommended.
- Wrap the chips onto two lines.
- Keep the top row only for things that change the selection (Select all, Invert selection) and move the file actions to the bottom.

**Same pattern elsewhere (check each):** a search for `horizontal` in `mobile/src` finds sideways scrolling in:
- `mobile/src/features/explorer/Breadcrumb.tsx:105` (the path; probably fine, it scrolls to the end).
- `mobile/src/features/preview/viewers/OfficeViewer.tsx:89` (sheet tabs).
- `mobile/src/features/explorer/Bars.tsx:131`, `mobile/src/features/explorer/ExplorerScreen.tsx:545`, `mobile/src/features/dual/DualPaneScreen.tsx:106` and `mobile/src/features/search/SearchParts.tsx:65` (long lines I did not read; likely chip rows).
- Tables in `CsvViewer.tsx`, `OfficeViewer.tsx:107` and `MarkdownViewer.tsx:122` scroll sideways because the content is wide; that is normal and stays.
Rule: a row of actions or filters should never need a sideways swipe to find a button.

**Related:** this and the three-dot menu idea above are the same design problem (where actions live); decide them together.

## Bug: the 3-button navigation bar covers the Copy buttons in Two panes

Found 2026-12-03 (owner report, reproduced on the owner's phone, Samsung SM-S918B, navigation mode 3-button).

**Repro:** open Two panes. The "Copy N to the right" and "Copy N to the left" buttons at the bottom are drawn under the system bar: the recents, home and back icons sit on top of both buttons and their labels (screenshot taken on the phone). Nothing was tapped or changed on the phone.

**Cause (probable):** `mobile/src/features/dual/DualPaneScreen.tsx` and `mobile/src/app/dual.tsx` have no safe-area inset code (a search for insets, SafeArea, bottom and paddingBottom found nothing), so the bottom row is laid out to the very bottom of the screen. With gesture navigation the bar is a thin line and goes unnoticed; with 3 buttons it covers the buttons. The other screens' bottom bars (explorer, preview) handle this; compare how they do it and use the same helper.

**Fix:** pad the bottom action row by the bottom safe-area inset (`useSafeAreaInsets().bottom`), the same as the toast does. Check other bottom bars for the same gap in 3-button mode.

**Test to add:** on the emulator with 3-button navigation (`cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.threebutton`), no bottom button overlaps the system bar. Check Two panes first, then every screen with a bottom bar.

## Bug: View options scrolls when everything already fits

Found 2026-12-03 (owner report, reproduced on the emulator, 1080x2400).

**Repro:** explorer, three-dot menu, View options. Every row fits on screen (Layout, Density, Sort by, Options, with space left below), yet a scroll bar shows on the right edge and a swipe up moves the content: the "Layout" label scrolled out of view by about 60 px and the list ended with empty space below it.

**Cause:** `ViewOptionsSheet` in `mobile/src/features/explorer/Sheets.tsx` always wraps its rows in a `ScrollView`, and the sheet in `mobile/src/design/components/Sheet.tsx` is capped at `maxHeight` 85%. The content is slightly taller than the viewport the ScrollView gets, so it scrolls, even though there is room on the screen. Sheet.tsx also has its own `ScrollView` wrapper (line 108) that other sheets may share.

**Fix (owner's rule: scroll only when needed):** measure the content and the available height; render a plain `View` when it fits and a `ScrollView` only when it does not (or set `scrollEnabled` from the measured sizes). Put it in the shared sheet component so every sheet gets it, then check the other sheets (favorites, apps, share, sort).

**Test to add:** a sheet whose content fits must not scroll or show an indicator; the same sheet on a small screen or with large text must scroll.

## Optional: reduce memory use (RAM)

Owner report 2026-12-03: the app shows 424 MB on the phone; Facebook shows 253 MB. Measured on the emulator (release build): 290 MB PSS, 316 MB RSS, plus 88 MB swapped. Native heap 51 MB, Java heap 31 MB, code 19 MB, other mappings about 75 MB, shared system libraries 110 MB. The phone was not connected, so no phone baseline exists yet.

**Floor:** about 100-150 MB is the React Native runtime and shared libraries; it cannot be cut without leaving React Native. Expected gain: 15-30% in a normal session, more after photo-heavy folders. Matching Facebook is unlikely.

**Where to save:**
1. Thumbnails and previews: `expo-image` in `Thumbnail.tsx`, `ImageViewer.tsx` and `PdfViewer.tsx` has no memory or cache limits. Request display-size thumbnails, cap the image cache, release it when the app goes to the background.
2. PDF pages: `PdfViewer.tsx` uses `windowSize` 5 and renders at device pixel ratio. Try 3 and screen resolution.
3. Text viewer: `TextViewer.tsx` uses `windowSize` 11; try about 5.
4. Memory pressure: clear the image cache on Android's trim-memory signal so the background footprint stays small (the settings screen reports this).
5. Release build: confirm Hermes bytecode and resource shrinking are on before claiming savings.

**Procedure:** (1) on the phone, record a baseline with `dumpsys meminfo com.zqamhieh.remote_file_explorer`: fresh start, after browsing a large folder, after opening PDFs; (2) apply 1-4; (3) remeasure and record before and after. If memory grows and does not come back after browsing, record it as a leak. Priority: optional.

## Idea: home-screen widgets and Bluetooth

Owner idea 2026-12-03. The scope was not specified, so the defaults below are recommendations to confirm before design.

### Widgets (Android home screen)
Recommended first set:
1. **Recent files / favorites:** tap opens the file or folder in the app (deep link through Expo Router).
2. **PC status:** online or offline per paired PC (the app already has an 8 s offline flag) and a tap to open its root.
3. **Quick upload:** a button that opens the share/pick flow to a chosen PC and folder.
4. **Transfers:** progress of running transfers.

Notes: a widget is a native Android `AppWidgetProvider`, not React Native. It needs Kotlin in `mobile/modules/rfe-transport/` or a library, added through `mobile/plugins/withRfeAndroid.js` (`android/` is generated and never committed). The widget must not hold the bearer token in plain text; it reads cached state the app writes (no network from the widget in v1) and any action opens the app. Do not break the OTA updater or the package id.

### Bluetooth
Bluetooth Classic and BLE are too slow for file transfer (about 1-2 Mbps in practice) and the transfer engine, pinned TLS and pairing are built on HTTPS, so the recommended role is **discovery and proximity**, not a data path:
1. **Nearby PC detection and wake:** the agent advertises over BLE (name plus a short fingerprint hash); the phone finds it with no IP and no mDNS, then connects over Wi-Fi. This fits the automatic connection route idea (a fourth, parallel probe).
2. **Pairing hint:** a BLE advertisement can open the pairing screen for a nearby PC; approval stays on the PC and TOFU pinning is unchanged.
3. **Optional:** auto-lock or "away" when the phone leaves range.

Notes: Android 12+ needs `BLUETOOTH_SCAN` and `BLUETOOTH_CONNECT` (runtime, with `neverForLocation`); older versions need location. The agent needs a BLE peripheral on Linux (BlueZ) and Windows (WinRT), which is new platform code and needs adapter checks. Anything sent over BLE is untrusted: never put a token or the pairing payload in an advertisement. Any agent API change ships its `protocol/openapi.yaml` edit in the same commit.

**Questions to confirm before design:** which widgets matter most; Bluetooth for discovery only (recommended) or as a real transfer fallback with no network.

## Quality of life: silent refresh everywhere, scroll position kept

Owner request 2026-12-03: when something changes on the PC (deleted, renamed, added by the PC or by another phone), every open screen updates silently, and a user scrolled halfway stays exactly where they were, never thrown to the top. The delete case is the example; the owner wants "tons" of silent refreshes across the app.

**What exists today (checked in code):**
- The agent already serves `GET /v1/events` (SSE, `agent/internal/next/api/handlers_events.go`): one event per changed kind, never a path or content, so it is a hint to refetch, not a diff.
- The app listens through `mobile/src/core/agentEvents.ts`; `useExplorer.ts:74` runs `quietRefresh()` (`explorerStore.ts:138`) on an event, and `ExplorerScreen.tsx:139` also polls the open folder with `startFolderPoll`. The apps list uses `useAppsEvents.ts`.
- So the explorer already refreshes quietly. **Not yet checked:** whether the list keeps its scroll position and selection across `quietRefresh`, and whether other screens listen at all. Reproduce first: two clients on one agent, delete from one, watch the other halfway down a long folder.

**Rules for every silent refresh:**
1. Keep the scroll position anchored to the item the user is looking at (by entry id/path, not pixel offset), so rows added or removed above do not shift the view; use `maintainVisibleContentPosition` or an anchor-by-key scroll after the update.
2. Keep selection, open menus, sheets and text the user is typing; drop only selected items that no longer exist, and say so quietly if it matters.
3. Update only what changed (diff by id/mtime/size), so no flicker, no spinner and no image reload.
4. Open preview of a deleted file: show "this file was deleted" instead of a blank or an error; same for a folder the user is inside.
5. Pause when the app is in the background; refetch once on return. Back off on error and stay silent (no toast on a failed background refresh).
6. Refetch by hint only (no path in the event), debounce bursts (for example a big delete) to one refetch.

**Screens to cover (recommended order):** explorer listing (delete, rename, add, move), Two panes (both panes), search results (drop deleted hits), trash (when something is deleted or restored elsewhere), favorites and pinned items (a favorite whose target is gone), transfers (a finished or cancelled transfer from another phone), device list and permission changes (a revoked or read-only device updates its buttons at once), host online/offline status, storage and free-space numbers, apps list (already done), thumbnails (a changed file refreshes its thumbnail).

**Agent side:** add event kinds only where a screen lacks one (for example trash, favorites, devices); keep the no-path rule; any API change ships its `protocol/openapi.yaml` edit in the same commit. Authz rules for the stream stay: admin-only kinds reach only admin devices.

**Tests to add:** a store test that a refresh after a deletion above the viewport keeps the anchor item in place; a two-client test that a delete on one reaches the other within a few seconds; a test that a failed background refresh shows no toast.

### Silent refresh: tested 2026-12-03 on the emulator (result)
Two clients are not needed to see it: the scratch agent's folder was changed from the PC while the app was open.
- **Works:** a new folder (`many`) created on the PC appeared in the open folder listing with no action, and the item count went from 4 to 5.
- **Bug:** in a folder of 80 files, scrolled to `file41.txt` at the top of the screen, three files above were deleted on the PC. After the quiet refresh the same screen position showed `file44.txt` at the top: the list kept its pixel offset, so the content jumped three rows. It did not go to the top, but the anchor is lost. This is rule 1 above, and the fix is the anchor-by-id scroll (`maintainVisibleContentPosition` or a scroll-to-key after the update) in the explorer list.

## Search filters: replace the sideways-scrolling chip row

Owner request 2026-12-03, same point as the sideways-scrolling rows above: filters in search must not need horizontal scrolling.

**Seen on the emulator:** under the search box the chip row is `All computers`, `Inside files`, `Any type ▾`, `Any size ▾`; on a 1080 px screen the fourth chip (`Any size`) is cut off at the right edge and only reachable by swiping sideways, with nothing saying more is there.
**Code:** `ScopeChips` in `mobile/src/features/search/SearchParts.tsx` (`ScrollView horizontal`), fed by `scopeChips()` in `HostSearchScreen.tsx:184`; a separate `SearchFilterSheet` already exists.

**Recommended design:**
1. One **Filters** button next to the search box (with a count badge when any filter is not default, for example "Filters · 2") that opens the existing filter sheet: every filter in one place, large rows, no sideways scrolling. The sheet applies at once and has a **Reset** button.
2. Under the search box show only the **active** filters as chips that wrap onto a second line (never scroll); tapping a chip's X removes that filter. Nothing is shown when no filter is active.
3. Keep the one choice people change most (where to search: this computer, all computers) as a visible toggle, since it also drives the "Search all computers" button on the empty result.
4. Apply the sheet scrolling rule from the View options entry: scroll only when the content does not fit.
5. Same treatment as the multi-select actions: no horizontal scrolling for anything the user must find.

**Test to add:** with the default font and with large text, every filter control is reachable without a sideways swipe; active-filter chips wrap; the badge count matches the active filters.

## Breadcrumb "…" menu: divider between folders and the path actions

Owner request 2026-12-03: with a deep path the "…" crumb opens a menu that mixes the hidden folders with the Copy path and Paste path actions; put a dividing line between the two sections so they are not confused.

**Code:** `BreadcrumbBar` in `mobile/src/features/explorer/Breadcrumb.tsx` (lines 56-79) passes one flat `items` array to `Menu` (`mobile/src/design/components/Menu.tsx`): the folders from `collapsed`, then `copyPathAction`, then `pastePathAction` (only when `onJumpTo` is given). `Menu` renders each item the same and has no divider support.
**Fix:** let a menu item carry `separatorBefore: true` (or accept sections) and draw a 1 px line in the outline colour with the menu's vertical padding; set it on the Copy path item. Optionally a small muted heading "Folders" above the first section. The same `Menu` is used elsewhere, so any menu can use it later (for example the three-dot menu redesign groups).
**Not yet reproduced on the emulator:** the "…" crumb only appears for a deep path (scratch folders `d1/d2/.../d6` were created under `/tmp/rfe-scratch/roots/` for this); the code shows the flat list.
**Test:** a menu with a separator renders the line between the sections and not at the ends; the breadcrumb menu has the separator before Copy path.

## Skeleton loading instead of always a spinner

Owner request 2026-12-03: use a skeleton (grey placeholder shapes) for some loads, chosen by what is loading, instead of a circular spinner every time.

**Today:** a skeleton already exists only for search results (`ResultSkeleton`, `SearchParts.tsx:148`, used at `HostSearchScreen.tsx:137`). The spinner (`ActivityIndicator`) is used in 14 files: `AppsScreen`, `HostSettingsScreen`, `trust`, `edit`, `PreviewChrome`, `StateViews`, `ConnectionDiagnosticsSheet`, `pair/request`, `pair/scan`, `PdfViewer`, `Button`, `DestinationPicker`, `LanPanel`, `ExplorerScreen`.

**Recommended rule (what shape is loading):**
- **Lists of rows** (explorer folder, destination picker, trash, transfers, apps, favorites, devices, search): skeleton rows with the same icon, two lines and size column as the real row, so nothing jumps when the data arrives. Show it only after about 300 ms, so a fast load shows nothing.
- **Grid view and photo folders:** skeleton tiles of the grid size.
- **Previews:** text file, a few grey lines; image, a grey block with the aspect ratio when known; PDF and documents, a page-shaped block; audio and video keep the spinner or the player's own state.
- **Settings and detail screens:** skeleton for the cards.
- **Keep the spinner for:** a button waiting on an action (`Button`), pairing and scanning steps, connection tests, anything with no known shape or a short wait, and pull-to-refresh.
- **Silent refresh** (see above) shows no skeleton and no spinner at all; skeletons are for the first load only.

**Build:** one shared `Skeleton` component in `mobile/src/design/components/` with a slow shimmer (respect the system "reduce animation" setting: no shimmer, a static grey), plus ready-made `RowSkeleton`, `GridSkeleton`, `TextSkeleton`; move `ResultSkeleton` onto it. Colours from the theme, dark mode included. Hide it from screen readers and announce "Loading" once.
**Tests:** the explorer shows skeleton rows while its first load is pending, then rows with no layout jump; no skeleton before the delay; the reduced-motion setting disables the shimmer.

## Settings switch: use a central (account) server or not

Owner request 2026-12-03 (repeated): an option in the app settings says whether the user uses a central server. When it is **off**, the app shows no "Sign in", "Sign in with account server" or "Create account" anywhere, so people who only pair with a code or QR never see account features.

**Recommended behaviour:**
1. A single switch in app settings, "Use an account server", **off by default** (new installs see only code/QR/approve-on-PC pairing). An existing install that already has an account-server login or account-paired computer keeps it **on**, so nothing disappears for people using it; they can turn it off.
2. When off, hide: the pairing-screen choices "Sign in", "Sign in with account server" (`pair/account-server`, `AccountServerForm.tsx`, `AccountScreen.tsx`) and "Create account"; the matching settings rows; and any "sign in" prompt on a computer that has accounts enabled (the agent health already reports `accountsOn`, `pairingService.ts:138`). A computer that requires an account then explains in one line that it needs "Use an account server" turned on, with a button to turn it on, instead of a dead end.
3. Turning it off does **not** sign out, delete accounts, revoke tokens or touch paired computers: it only hides the screens. Turning it off while signed in asks once ("Stay signed in, hidden" or "Sign out"), the safe default being hidden.
4. Federated renewal (`federatedRenewal.ts`) keeps working while the data exists, so a hidden account never silently expires a paired computer.
5. The setting is local to the phone (settings store); no agent or `protocol/openapi.yaml` change.

**Open points to confirm:** default off for new installs; keep existing account users on; and the "Create account" screen is not in the code I searched (only the account-server login is), so confirm where creation lives (the agent `adduser` CLI or a screen) before listing it.
**Tests:** with the switch off, no pairing or settings screen contains the three entries; with it on they appear; an existing install with an account starts on; toggling never changes stored tokens.

### Memory baseline on the owner's phone (2026-12-03, SM-S918B, 1440x3088, Android 17)
Read-only `dumpsys meminfo` on the running app, no actions taken: **393 MB PSS, 536 MB RSS**, which matches the 424 MB the owner saw. Native heap **117 MB** (the emulator: 51 MB), Graphics **73 MB** (emulator: 0), Dalvik heap 40 MB (emulator: 31 MB), unknown 55 MB, swap 0.
**Reading:** the gap from the emulator is native heap and graphics, that is, decoded images and thumbnails (a 1440x3088 screen decodes larger bitmaps), so item 1 (thumbnail and image cache limits, display-size decoding, release in background) is the main lever. The state of the app when read (which screens had been open) is unknown, so take a clean baseline before the fix: force-stop, open one big folder, record, open a PDF, record.

### Memory: refined optimization list (2026-12-03, after reading `Thumbnail.tsx` and `agentClient.ts`)
**Already fine:** thumbnails are fetched at a fixed size (`GET /v1/thumb?size=`), de-duplicated and cancellable (`mobile/src/features/explorer/thumbnails.ts`), so they are probably a small part of the phone's 117 MB native heap.

**Optimize, biggest likely win first:**
1. **Full-size images in the viewer:** `ImageViewer.tsx` probably decodes the full-resolution photo (a 12 MP photo is about 48 MB decoded). Request a screen-sized image from the agent and load the original only when the user zooms.
2. **Photo swiping:** the preview pager (`mobile/src/app/preview.tsx`, `windowSize` 3) can hold three full images at once. Unload the neighbours' full images and keep only thumbnails.
3. **PDF pages:** `PdfViewer.tsx` renders at device pixel ratio with `windowSize` 5. Render at screen width and keep 3 pages.
4. **Background trim:** drop the image cache and viewer bitmaps on Android's trim-memory signal and when the app goes to the background (this is the figure the settings screen shows).
5. **Large text files:** `TextViewer.tsx` uses `windowSize` 11; lower it to about 5.

**Expected gain:** about 100-150 MB less after browsing photos or PDFs, 20-40 MB less at idle. The React Native floor (about 150 MB) stays.
**Measure first:** on the phone, force-stop the app, open only the folder list and record `dumpsys meminfo`. If the idle native heap is already high, find that cause before the image work. Then record after one big photo folder, after opening a large photo, and after a PDF; repeat after each fix. An agent change (a size parameter for full images) ships its `protocol/openapi.yaml` edit in the same commit.

### Memory: clean baseline on the owner's phone (2026-12-03, after force-stop and relaunch)
Fresh start, Home screen only: **243 MB PSS** (369 MB RSS); after Home finished loading: **236 MB PSS**. Native heap 42 MB, Java heap 19-30 MB, Graphics 77-79 MB (GPU buffers for a 1440x3088 screen, present at idle). The earlier reading of **393 MB PSS** (native heap 117 MB) came from a session that had been used.
**Reading:** about 75 MB of native heap was added by use, not by startup, which supports the plan: images and previews (and what stays cached after them) are the cost, and the idle floor is about 240 MB here. Graphics at idle (77 MB) is a separate item worth a look (window and surface count, large background bitmaps). Next measurement: after opening one big photo folder, one large photo and one PDF, and then after leaving them, to see how much is released.


**Decisions 2026-12-03:** the account-server settings exist both per device and in the app settings; the enable/disable switch lives in the app settings; default is off (confirmed).

## Device test results 2026-12-03
Verified on the emulator: #12, #14, #15, #28, #38, #39, #40 pass. #27 (folder-error Retry gave no feedback) failed, fixed in 2447ab26 with a unit test; not re-verified on a rebuilt APK. #25 and #30 not fully verified on a device. Untested: queued uploads, Revoke-offline on the emulator, the desktop typed-code dialog (unit tests only).


## Remaining work, recorded 2026-12-03 (for the next session)
1. **Release the unreleased fixes (needs the owner's go-ahead):** about 59 commits on `master` since `v1.0.1` (Retry spinner #27, share-link Range fix, review nits). Needs app `v1.0.2` (versionCode 85) and a new `host-v*` release (the share fix is agent-side), then `tools/publish-manifest.sh <version>`. Published so far: `v1.0.1` (84) and `host-v1.0.4`.
2. **rfe-otaz:** the owner confirms `01274be3` fixed the failure they saw, then close it.
3. **Not verified on a device:** #25, #30, queued uploads, Revoke-offline on the emulator, the desktop typed-code dialog (unit tests only). #27 is fixed and unit-tested but not re-checked on a rebuilt APK.
4. **rfe-pksk:** close the children verified on the emulator (12, 14, 15, 27, 28, 38, 39, 40) once the owner agrees; 13, 22 and 37 are partial (VLAN 2026-12-06).
5. **Known limits from the code review (2026-12-03):**
   - Share-link Range accounting counts bytes requested, in memory; a restart or a plain GET after ranged reads can deliver part of a file again (see the `Claim` comment in `agent/internal/next/share/share.go`).
   - Ranged requests on a valid share link skip the per-IP rate limiter.
   - `HostSearchScreen.tsx`: the rerun-after-reconnect flag is also set while the host status is still unknown, so one failing query can rerun once.
   - `humanizeError.ts`: the pairing lock is matched by the agent's English text; give the agent a distinct code such as `PAIR_LOCKED`.
   - `withRfeAndroid.js`: the share-intent probe queries a content provider on the main thread, covers only `ACTION_SEND`, and `onNewIntent` catches every `RuntimeException`.
   - `drives_linux.go`: `autofs` mounts, read-only mounts under `/snap/` and mounted ISO/UDF discs are hidden from the drive list.
   - Share history stamps "served" on the first ranged probe, before any bytes are delivered.
6. **Waiting for next session (owner decision 2026-12-03):** widgets, Bluetooth, automatic connection route defaults, the Add apps page (catalog only or custom apps by path; global or per device), One core (rfe-6rgz.13 Windows release gate, .8, .9 central server).
7. **Also open:** the memory optimization list (clean baseline 243 MB PSS on the owner's phone) and the account-server on/off switch (app settings, off by default) are written above and not built.
