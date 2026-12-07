# Mockup checklist

Look here before drawing a screen. `[x]` drawn, `[ ]` missing.

## Home (ring-home-dividers.html)

- [x] Rounded header

## Selection (ring-selection-mix.html)

- [x] Closed
- [x] Open

## Search and filters (ring-search-filter-advanced.html)

- [x] Closed
- [x] Normal filters
- [x] Advanced open

## Photo preview (ring-preview-sheet-final.html)

- [x] Final

## Audio player (ring-audio-player-final.html)

- [x] Dock and turn
- [x] States: Full player, Bubble, Left corner, Pill, Stop

## Transfers (ring-transfers-redesign.html)

- [x] Ledger
- [x] States: List, Row open, Small file saved

## Settings (ring-settings-redesign.html)

- [x] Trust card

## App update (ring-update-redesign.html)

- [x] What is new
- [x] States: Available, Downloading, Ready, Failed, Permission

## Pairing (ring-pairing-story.html)

### Start

- [x] First run
- [x] Add: looking
- [x] Add: found
- [x] Add: none found
- [x] Add: by address

### A. Scan the code

- [x] Play it
- [x] Camera permission
- [x] Scanning
- [x] Checking
- [x] Not an RFE code
- [x] First owner only
- [x] Added

### B. Ask the computer

- [x] Play it
- [x] Contacting
- [x] Type this on the computer
- [x] Added

### B. When it does not work

- [x] Refused
- [x] Timed out
- [x] Computer not accepting
- [x] Unreachable
- [x] Identity changed
- [x] Computer too old

### C. With an account

- [x] Sign in
- [x] Trust a new computer
- [x] Sign in failed
- [x] Create account
- [x] Account server
- [x] Accounts off

## Photo backup (ring-photo-backup.html)

- [x] Live: tap everything
- [x] Not set up
- [x] Up to date
- [x] Copying
- [x] Waiting for Wi-Fi
- [x] Waiting for charging
- [x] Paused
- [x] Can’t reach
- [x] Not accepted
- [x] Photo access off
- [x] Albums gone
- [x] Computer 1 of 3
- [x] Photo access 2 of 3
- [x] Albums 3 of 3
- [x] Done
- [x] Back up to
- [x] Albums
- [x] When
- [x] What to copy
- [x] Copying
- [x] History
- [x] Pause for a while
- [x] Reset
- [x] Free up space
- [x] Notifications

## The rest (ring-rest.html)

### Trash

- [x] Trash
- [x] Delete forever
- [x] Empty trash
- [x] Nothing in it
- [x] Computer offline

### Share into RFE

- [x] Choose computer
- [x] Choose folder
- [x] Name already there
- [x] Nothing received
- [x] No computer yet

### Opening files

- [x] Photo: tap or hold its thumbnail
- [x] Photo, tapped
- [x] Video
- [x] Video quality
- [x] PDF
- [x] Text
- [x] Text, ⋮ options
- [x] Markdown
- [x] Markdown source
- [x] CSV
- [x] Office document
- [x] Archive
- [x] Could not open

### Text editor

- [x] Editing
- [x] Leaving unsaved
- [x] Changed on the computer
- [x] Computer offline

### Two panes

- [x] Pick and copy
- [x] Folder across computers

### Apps

- [x] List
- [x] Close an app
- [x] Access off
- [x] None found

### Storage usage

- [x] Usage
- [x] Incomplete
- [x] Empty folder

### About, connection and trust

- [x] About
- [x] Connection
- [x] Diagnostics
- [x] Trust
- [x] Forget

### Settings, the pages behind each row

- [x] Connection
- [x] Direct HTTPS address
- [x] Computer
- [x] Rename
- [x] Upload limit
- [x] Wake on LAN
- [x] About
- [x] Disconnect

### Search all computers

- [x] Too short
- [x] Results
- [x] Nothing found
- [x] Save search
- [x] Saved and recent

### Popups for files

- [x] New
- [x] One file
- [x] Details
- [x] New folder
- [x] Rename
- [x] Batch rename
- [x] Permissions
- [x] Delete
- [x] Choose destination
- [x] Which computer
- [x] Go to path

### Popups elsewhere

- [x] Computer menu
- [x] Saved computer
- [x] Computer note
- [x] Finished transfer
- [x] Transfers menu
- [x] Name clash
- [x] File changes waiting
- [x] Discard a change

### Computers page

- [x] Computers
- [x] A computer’s ⋮

### Files tab with no computer

- [x] Nothing picked

### Favorites

- [x] With favorites
- [x] None yet

### View options

- [x] Layout and density
- [x] Scrolled: sort and options

### Result popups after a file action

- [x] Some items failed
- [x] Compare

## Nameplate (computer, files, states) (ring-nameplate.html)

### A computer and its files

- [x] Switching computers
- [x] A folder
- [x] Photos, three picked

### One file and its actions

- [x] Share link

### Moving files and this phone

- [x] This phone
- [x] Phones with access

### Empty, offline, broken, loading

- [x] Empty folder
- [x] Computer asleep
- [x] Connection lost
- [x] Identity changed
- [x] No results
- [x] No transfers
- [x] Reading a big folder

### Dark

- [x] A folder, dark

## Approved 2026-12-07 (ring-extras.html)

- [x] App lock: locked
- [x] Folder ⋮ menu
- [x] Command palette (centred)
- [x] Path "…" sheet
- [x] Folder extras: paste bar, tag chips and hidden count, loading more failed
- [x] Home: editing pinned
- [x] Share link made
- [x] Trust: recent activity
- [x] File visibility override on

## Skipped: same layout as a drawn screen

- Confirm dialog: remove bookmark, block phone, remove phone, not enough space
- Input dialog: zip name, bookmark tag, paste a hash, "Only inside" folder, new file name, phone nickname
- State page: access removed, no longer paired, no file access, saved location unavailable, can't open folder,
  filter matches nothing, too large or nothing to preview, nothing to edit, two panes with no computer
- Empty line: nothing kept offline, no downloads, empty destination folder, pair a second computer
- Batch rename find and replace; name conflict; offline banners; search stopped-early banner; previews-off note
- Trust, connect and Computers page ⋮ menus; search "Matching text" row
- Share link with the address hidden (same sheet, other words)

Removed from the review page as duplicates (2026-12-07):

- Checksum matches / does not match: ring-rest "Result popups after a file action"
- App lock, no screen lock: same layout as locked
- Home update banner and transfer strip: ring-update-redesign "Banner that grows", screens.js home
- Delete with "Delete forever": ring-rest Delete popup (the app also has a "Delete forever" button)
- Share link expired: same sheet as before creation
- Recent activity, nothing yet / not the owner: empty lines
- File visibility, scrolled: same chip groups
- Phones with access, waiting: ring-nameplate "Phones with access" (the shipped agent allows approval only on the computer)
- Trust permissions and sign-in: ring-rest Trust page (the app lists eight permissions, drawn as three groups)

## Not drawn on purpose

- Peek sheet: holding a thumbnail opens the photo preview ("Photo: tap or hold its thumbnail")
- Drives and shared folders lists (Home "Places" replaces them)

## Every app route (mobile/src/app) and where it is drawn

| Route | Drawn in |
| --- | --- |
| (tabs)/index | ring-home-dividers |
| (tabs)/files | ring-nameplate "A folder"; ring-rest "Files tab with no computer" |
| (tabs)/phone | ring-nameplate "This phone" |
| (tabs)/transfers | ring-transfers-redesign |
| onboarding | ring-pairing-story "First run" |
| pair/index, scan, request, login, register, account-server | ring-pairing-story |
| workspaces | ring-rest "Computers page" |
| host/[id]/about, connect, trust | ring-rest "About, connection and trust" |
| host/[id]/settings | ring-settings-redesign; ring-rest "Settings, the pages behind each row" |
| host/[id]/apps, usage | ring-rest "Apps", "Storage usage" |
| host/[id]/phones | ring-nameplate "Phones with access" |
| host/[id]/search | ring-search-filter-advanced |
| search | ring-rest "Search all computers" |
| preview | ring-preview-sheet-final, ring-audio-player-final, ring-rest "Opening files" |
| edit | ring-rest "Text editor" |
| dual, share, trash | ring-rest "Two panes", "Share into RFE", "Trash" |
| settings/photo-backup | ring-photo-backup |

_layout and +native-intent files are not screens.

## Emulator walkthrough (2026-12-07, rfe_test, throwaway agent)

Walked: home, computer switcher, computers page, add a computer, sign in, identity changed, waiting for approval,
camera permission, folder, folder menu, view options, command palette, favorites, trash, two panes, new, search,
text, CSV, photo, audio, video and PDF preview, text editor, selection, home menu, this phone, photo backup,
transfers, computer settings, file visibility, apps (off), about, usage, trust, connection, diagnostics, phones with
access, share into RFE, share link made, apps list.

No new screen layout. More content than drawn: trust and file visibility (now on the review page); diagnostics repeats
its rows for each route (same layout, skipped).

Not reached (code reading only): app lock (no switch in the app), update (no newer release), scanning a real QR code
(the emulator camera sees none).

## Drawn more than once

- Connection: "About, connection and trust" and "Settings, the pages behind each row"
- About: the same two groups
- Computer menu: "Computer menu", "Saved computer", "A computer's ⋮" (check which the app really has)
- Name clash popup: Share into RFE and Popups elsewhere
- Identity changed: Pairing and Nameplate
- Pairing "Play it" screens repeat earlier ones on purpose (animation)

## Removed 2026-12-07 (owner)
- Phones with access: removed from every mockup; managed on the computer only. The app still shows it to owner phones.
