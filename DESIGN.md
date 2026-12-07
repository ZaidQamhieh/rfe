# Ring: the RFE mobile design

Ring is the design language of the RFE Android app. It was worked out on the photo backup feature and is meant for the **whole app**. This file explains how to design a new screen so that it looks and behaves like it belongs.

Reference mockup (every value below comes from it): `design/mobile-redesign/photo-backup-03-ring.html`. Open it in a browser; the first phone is clickable. If this file and the mockup disagree, the mockup wins and this file gets fixed.

---

## 0. What "the design" means

"Ring" is not the circle graphic. It is the sum of:

- how options are presented,
- the layout of a page,
- how round things are,
- how popups, sheets and dialogs look and when they appear,
- buttons, icons, wording and motion,

applied the same way on every screen. A screen with no circle on it can be fully Ring. A screen with a circle and a segmented control is not.

A design is a change of **layout, shape, presentation and motion, not of colours**. Ring uses the app's existing graphite palette, fonts and behaviour. Never "redesign" a screen by recolouring it.

### What Ring replaces

The earlier Nameplate redesign keeps its colours, fonts, icons and behaviour. These presentation rules of it are **superseded**:

| Before | Ring |
|---|---|
| Flat rows, no cards | Rows grouped in rounded cards |
| Radius 16 sheets, 8 controls | 32 sheets and dialogs, 28 cards, pills for buttons |
| Segmented controls | One radio row per choice |
| Left-aligned dialogs, buttons side by side | Centred, buttons stacked full width |
| One-word buttons | Short verb phrase that says what happens |
| A blocking condition shown inside the page | A popup when the user tries to act |

---

## 1. The five ideas

1. **One thing first.** The top of a screen answers one question: "what is the state?" or "how much?". One picture, one sentence, one button.
2. **Everything else is a list of rows.** Settings, choices, navigation and actions are all the same row. Learn one row, you have learned the app.
3. **Every choice explains itself.** A row has a title and, when the title alone leaves a doubt, one line saying what happens if you pick it.
4. **Soft and round.** Big radii, circles, pills. No sharp control anywhere.
5. **No odd one out.** If one block on one page looks different from the same kind of block elsewhere, it is wrong, even if it looks fine by itself.

---

## 2. How to design a screen

Follow the steps in order. Write the answers down before drawing.

### Step 1: list what the screen must do
Every action, setting, state and error. Nothing gets dropped to make the design cleaner. Check each against `protocol/openapi.yaml`; a mockup must not invent agent behaviour without saying so.

### Step 2: list the states
Not set up, empty, loading, working, done, paused, waiting on a condition, failed (each distinct failure), no permission, offline. Each state is designed, not left to "and an error message".

### Step 3: find the hero
Ask: is there one amount, progress or state this screen exists to show?

- **Yes, a share or a progress** (38% copied, 312 of 1,284 can be freed): ring.
- **Yes, a count with a healthy/unhealthy meaning** (1,284 backed up, 3 not accepted): ring, full.
- **No, the screen is an introduction, empty state or success**: big circle icon.
- **No, the screen is a list or a form**: no hero. Start with the cards. Do not force a ring.

Content screens (file list, photo grid, search results, preview) have no hero: the content is the screen.

### Step 4: write the sentence pair
A heading that says the state in plain words, and one line saying why or what next. "Waiting for charging" / "Photos copy while this phone charges." If you cannot write it, you do not understand the state yet.

### Step 5: choose one primary action
At most one pill button per screen. It is the thing most people want in this state, and its label changes with the state: Back up now, Pause, Resume now, Try again, Open settings, Choose albums. Other actions become rows or top-bar icons. A screen with nothing to do (a settings page that saves instantly) has no button.

### Step 6: group the rest into cards
Group by what the user is thinking about ("where", "what", "when"). Two to five rows per card. Order cards by how often they are used. Destructive actions go last, alone, as a red text row.

### Step 7: pick the control for each row

| The user is | Use |
|---|---|
| Turning one thing on or off | Row with switch |
| Choosing exactly one of 2 to 6 | A card of radio rows, one per choice |
| Choosing one of many (computers, folders) | Radio rows on their own page |
| Choosing several | Rows with switches |
| Going somewhere | Row with chevron; the second line shows the current value |
| Starting a secondary action | Row with leading icon |
| Editing a value | Row with edit icon |

Never: segmented control, dropdown, spinner picker, row of chips used as a setting, a grid of stat tiles.

### Step 8: decide page, sheet, dialog or popup

| Situation | Surface |
|---|---|
| A group of related settings, or a long list | Page, slides in |
| A short choice about what is on screen (pause for how long) | Bottom sheet |
| Confirming something that is hard to undo | Dialog |
| The user tapped an action that cannot run right now | Popup |

### Step 9: add motion (section 8)

### Step 10: lay every screen side by side
All pages, all states, in one scrollable page. Look at each block and ask "where else does this appear, and is it identical?" Fix every mismatch, not just the first one you notice.

---

## 3. Layout

Design width 412dp, height 892dp.

```
 status bar
 [<]            Title            [⋮]     top bar, 56, title centred
              .--------.
             /          \                 hero, 168 circle
            |   1,284    |
             \ backed up/
              '--------'
              Up to date                  heading, centred
       one line saying what next
     (           Back up now       )      pill, full width
     .----------------------------.
     | icon  Title            >   |       card of rows
     |       current value        |
     |----------------------------|
     | icon  Title            >   |
     '----------------------------'
```

- Page side padding 16. Vertical gap between blocks 12.
- Top bar: height 56, title 500 20/28 **centred**. Back button left (48 circle target). Right slot holds one icon button or an empty 48 spacer, so the title stays centred.
- The whole page below the top bar scrolls; the scrollbar is hidden.
- In step flows the pill sits below the scroll area, 16 from the sides, 12 from the bottom. Elsewhere it sits right under the sentence pair, above the cards.
- Spacing is on a 4px grid.
- A search or filter field has **12 below it** before whatever comes next (filter card, group label, results), whether the field sits in the top bar or under it. Never let it sit against the next block.
- Nothing touches. A button, card, header or caption keeps at least 8 from its neighbour, 16 between a header card and the button under it, and 16 from the screen sides. Buttons that answer a row sit inside that row's card. A card that changes height fits its content, with no empty band. Check every state, dark included.

### State pages

A state page is a page whose whole content is a ring (or the pairing graphic), its heading and line, and its buttons, with no list under it: empty, offline, nothing found, permission needed, load failed, success, first run, waiting.

- The ring's centre sits **45% down the screen** on every state page, so the group reads as centred and does not jump between pages.
- Anchor the ring, not the group: a longer line or an extra button grows downwards.
- A button the design pins to the bottom (step flows, first run) stays there.
- A filter row or the top bar above does not move the ring.
- If the content is too tall to fit, move it up only as far as needed.
- A page with a card or list under the ring (Transfers, photo backup home, Update) is not a state page: it starts under the top bar.

In mockups, include `design/mobile-redesign/ring-center.js`.

## 4. Shape

| Thing | Radius / shape |
|---|---|
| Cards | 28 |
| Bottom sheet | 32, top corners |
| Dialog and popup | 32, all corners |
| Primary button | pill, 52 high (radius 26) |
| Dialog buttons | pill, 44 high (radius 22) |
| Small row button (Retry) | pill, 36 high (radius 18), outline |
| Icon buttons | circle, 48 |
| Thumbnails in rows | circle, 48 |
| Calendar day markers | circle, 36 |
| Popup icon holder | circle, 56 |
| Switch | 52×32 pill, 24 knob |
| Radio | 24 circle |
| Progress bars | 4 high (8 when it is the main thing), rounded ends |
| Progress ring | round line caps |

### Fixed sizes

These never change between states or screens. Colour, icon and words show the state; size does not.

| Thing | Size |
|---|---|
| Hero circle (every ring and big circle icon) | 168×168, drawn stroke 8 |
| Icon inside it | 40 |
| Primary button | 52 high, full width, 16 from the sides |

No smaller or larger variant, including "not set up" and short screens: scroll instead.

Photos and videos shown **as content** (grid, preview) are not turned into circles. Circles are for the small thumbnail that identifies a row.

### Similar buttons (owner, 2026-12-07)
Buttons that sit together and do the same kind of job (Block and Remove, Dismiss and Paste) are **always the same width and height**, whatever their labels or icons. Share the row equally.

### No phone management on phones (owner, 2026-12-07)
No phone, owner included, shows Phones with access: no Home shortcut, menu entry, Settings row or page. Phones are managed on the computer.

## 5. Colour and type

Existing tokens; do not add any. Surfaces follow Material 3 tone steps: no pure white, the page is the lightest surface in light mode, cards and bars sit one step away. A bottom sheet is paper with sheet-coloured rows. The bottom bar has no top border. These values replace the ones in `style.css`.

| Token | Light | Dark | Use |
|---|---|---|---|
| paper | `#f9f9f6` | `#131514` | page background (tone 98 / 6) |
| sheet | `#eeeeeb` | `#1f2120` | cards, bottom bar, dialogs (tone 94 / 12) |
| ink | `#1c1d1a` | `#ececea` | main text, ring arc, selected radio |
| ink-2 | `#51534c` | `#adb0ae` | explanations, leading icons |
| ink-3 | `#676961` | `#8f9290` | group labels (4.5:1 or better) |
| rule | ink 9% | white 9% | card outline, row divider |
| rule-2 | ink 18% | white 18% | outline buttons, grab handle |
| fill | `#e8e8e5` | `#2a2c2b` | icon holders |
| fill-2 | ink 8% | white 8% | ring and bar track, switch off |
| ac / on-ac | `#1a1a1a` / `#fff` | `#f2f2f0` / `#0e0e0e` | primary button, switch on |
| go | `#3c7830` | `#8fcf7a` | success tick |
| wait | `#9a5b0b` | `#e2a65c` | waiting, paused |
| stop | `#b3261e` | `#f0716b` | failure, destructive |
| scrim | black 45% | black 45% | behind sheets and dialogs |

Colour carries meaning only: amber means waiting, red means failed or destructive. A normal screen is black, white and grey.

Type: Figtree 400/500/600 for words. JetBrains Mono **only** for figures and paths.

| Role | Style |
|---|---|
| Ring number | mono 500 30/40 |
| Hero heading | 500 22/28, centred |
| Top bar and dialog title | 500 20/28 |
| Button | 500 16/20 |
| Row title | 500 15/20 |
| Hero line, dialog text | 400 14/20, ink-2 |
| Row explanation, note, ring caption | 400 13/18, ink-2 |
| Group label | 500 13/16, ink-3, sentence case |
| Path | mono 400 12/18 |

No uppercase tracked labels. No text under 12.

## 6. Components

### 6.1 Ring
- Box 168×168 (drawn stroke 8). SVG viewBox 216, centre 108, radius 96, stroke 10, round caps, circumference 603. Rotated −90° so it starts at the top.
- Track fill-2. Arc ink; red when the state is a failure.
- Arc length = `603 × percent / 100`.
- Middle: a figure ("1,284", "38%", "1.2 GB") or a 40 icon, plus a short caption ("backed up", "46 of 120", "paused").

| State | Ring | Middle |
|---|---|---|
| Healthy | full | total, "backed up" |
| Running | arc at progress | percent, "46 of 120" |
| Part of a total | arc at share | amount, "can be freed" |
| Paused | amber dashed (`6 24.16`), turning slowly | pause icon, "paused" |
| Partly failed | red arc short of full | count, "not accepted" |
| Failed | full red | warning icon, "can't reach" |
| Not set up | fill-2 outline circle, same size and stroke | the feature's icon |
| Blocked by a condition | **stays healthy** | unchanged; the popup says why |

One ring per screen, never several small ones. Do not put a ring on a screen with nothing to measure.

### 6.2 Sentence pair
Centred, 8 padding, 4 gap. Heading 22/28, line 14/20 ink-2. On a page that opens with a question ("Choose a computer"), the second line may be "Step 1 of 3".

### 6.3 Primary button
52 high, full width, ac background, on-ac text, icon 18 before the label with 8 gap. **Same filled style in every state**; the icon and words say what changed. Do not switch to an outline version for pause or retry.

| Label | Icon |
|---|---|
| Back up now, Start backup | upload arrow |
| Pause | pause |
| Resume now | play |
| Copy on mobile data once | signal bars |
| Copy now anyway | bolt |
| Try again, Retry | retry arrow |
| See which | warning triangle |
| Open settings | sliders |
| Choose albums | image |
| Turn on | power |
| Set up … | plus |
| Continue | right arrow |
| Allow … | check |
| See progress | up and down arrows |
| Review … | save |

For a new action, pick the icon of the same meaning and reuse it everywhere that meaning appears.

### 6.4 Card and group label
Card: radius 28, sheet background, 1px rule outline drawn as a shadow, no drop shadow, clips its rows. Optional label above it (padding 8 top, 4 sides). A note for a whole card goes under it (13/18 ink-2, margin 4/8).

### 6.5 Row
Min height 64, padding 8/16, gap 14, 1px rule between rows. Order: leading (coloured icon, see 6.10, or 48 round thumbnail, or nothing), title and explanation, trailing (chevron 20, switch, radio, edit icon, or nothing). The whole row is the touch target.

Explanation rules:
- Navigation row: show the **current value** ("Studio PC · Pictures/Phone").
- Switch row: say the consequence ("Skips files over 500 MB").
- Radio row: say what picking it does ("A folder for each month").
- Leave it out rather than restating the title.

All rows in one card use the same leading style: all icons, all thumbnails, or none.

### 6.6 Radio rows (instead of segmented controls)
Selected: the 24 circle gets a 7 inset ring of ink. Unselected: 2px ink-3 ring. Example: "Off / Only when you tap Back up now", "Hourly / Checks every hour".

### 6.7 Item rows (queues, history, failures)
Min height 60, round thumbnail, name, size or reason. Trailing: green tick when done, a small outline pill ("Retry") when it needs the user, nothing while waiting (say "waiting" in the second line). The running item has a 4 bar under its text.

### 6.8 Step bar
Segments 4 high, gap 6, side padding 20; done and current are ink, the rest fill-2.

### 6.9 Big circle icon
For introductions, permission requests, empty and success states: the 168 outline circle (fixed size, see §4), 40 icon, heading, one or two lines, then the pill.

### 6.10 Coloured icons (owner, 2026-12-07)

Phone and Transfers use our own pictures, `emoji/phone_plain.svg` and `emoji/transfers_plain.svg` (owner, 2026-12-07). Audio is `emoji/audio_bars.svg`; a disk is `emoji/drive_disk.svg`, never a media picture.
Icons that name a thing or a destination are **coloured**, never grey line icons: the Home shortcuts (Apps, Trash, About, Settings), places (folder, home, drive), files, folders, computers and phones, and the leading icon of menu and settings rows.
- Set: Microsoft Fluent Emoji Flat, in `design/mobile-redesign/emoji/` (see its `LICENSE.txt`), as in `design/mobile-redesign/screens.js`.
- One meaning, one icon, everywhere. A new meaning gets a new file from the same set.
- Controls stay one-colour line icons: back, close, ⋮, chevron, search, switch, radio, and the icon inside a button.
- Real thumbnails still replace the icon.

## 7. Surfaces over the page

All share: scrim black 45%, tap outside or system Back closes, centred headings.

### 7.1 Popup ("it can't start")
Use when the user taps an action and a rule blocks it. Do not turn the page into an error state: the page keeps showing the healthy picture and "74 photos waiting".

Contents, top to bottom, all centred, 12 gap, 24 padding, 24 from the screen sides, about a quarter down:
1. 56 circle with a 28 icon of the cause (wifi, battery),
2. title: "Can't start backup",
3. one sentence with the reason and the setting behind it,
4. pill that overrides once ("Copy on mobile data once"),
5. text button "Not now".

Role `alertdialog`.

### 7.2 Confirm dialog
Centred title as a question ("Reset backup record?"), text saying exactly what will happen and what will not, then stacked full-width buttons: the action on top (red if destructive, labelled with its verb), plain "Cancel" below. Never "OK" / "Yes".

### 7.3 Bottom sheet
Radius 32, padding 12/16/24, grab handle 40×4 in rule-2. Centred title and one line. Then a card of rows, each with an icon, a title and what happens ("For 1 hour" / "Resumes at 18:00"). Picking a row acts and closes; no Save button. A sheet tall enough to cover most of the screen starts 88 from the top and gets a close button.

### 7.4 What does not exist
No toast carrying information the user needs later, no floating action button, no banner stacked above the hero, no popup that appears by itself without the user doing something.

## 8. Motion

**One speed: 300ms** for every transition (page enter, sheet, dialog, popup, scrim, switch, icon change, ring draw, morphs). In the mockups `design/mobile-redesign/ring-motion.js` enforces it.

| What | Motion |
|---|---|
| Page enters | fade with 16 slide from the right |
| Ring draws | from empty |
| Button icon changes | from scale 0.4 and −45° |
| Sheet | up from the bottom |
| Dialog and popup | up |
| Scrim | fade |

Things that show time passing keep their own length: progress, countdowns, spinners, scripted demos, and the paused ring (one turn per 24s, linear).

Easing `cubic-bezier(.65,0,.35,1)`. Motion explains a change; nothing bounces, pulses or loops for decoration (the paused ring is the one slow exception, because it says "held, not dead"). With reduced motion on, everything is instant.

## 9. Words

### Length (owner, 2026-12-07)

- Explanatory text is **at most 5 words**.
- Remove it wherever it is not needed.
- Only a complex thing may go **up to 8 words**, and only when needed.
- Too long: "On the computer, open RFE and choose Pair a phone. Point this camera at the code it shows."
- This limit wins over the longer examples below and elsewhere in this file.

### Wording

- Plain words. The heading states the fact: "Can't reach Studio PC".
- The next line says what to do: "Check that it is on and on the same network, then try again."
- Buttons are verbs that say the result.
- Use the computer's name, not "the host" or "the server".
- Give real numbers and times: "Resumes at 18:00", "312 photos · 1.2 GB".
- Say what is safe before something that sounds risky: "Each one is checked there before it is removed."
- No emoji in text, no exclamation marks, no "Oops".
- Fingerprint values are never shown, not even behind a tap. Addresses stay under a closed "Technical details".

## 10. Applying Ring to the rest of the app

These are starting points, not approved designs. Mock each one and get approval.

| Screen | Hero | Primary action | The rest |
|---|---|---|---|
| Computers (home) | none, or the current computer's storage ring | none, or Add a computer when empty | computers as rows with round pictures, in cards |
| Folder list | none | none | rows in a card; round thumbnail or file-type picture |
| Photo grid | none | none | content stays square-ish; selection actions at the bottom |
| Preview | the file | none | details in a sheet as rows |
| Search | none | none | pill search field; filters are radio rows in a sheet, not segmented bars |
| Transfers | ring for the running total | Pause or Resume | item rows grouped by day or state |
| Storage / cleanup | ring: used of total | Review … | categories as rows |
| Pairing | big circle icon, step bar | Continue | the 8-digit number stays the biggest element |
| Settings (one computer) | trust ring: green when the pinned identity just answered | none | one card of rows (Connection, Computer, Wake on LAN, About) that open in place |
| Settings (app) | none | none | cards of switch, radio and navigation rows |
| Update available | ring while downloading | Install | release notes as rows |
| Offline computer | red or grey ring with icon | Try again | what is still usable, as rows |

Behaviour never changes because of the design: transfer engine, certificate pinning, approve-on-PC pairing, permissions and networking stay as they are. An already agreed mockup (home action row, selection, search) keeps its behaviour and takes Ring's presentation; ask before changing what it does.

## 11. Mockup workflow

1. Work in `design/mobile-redesign/`, one self-contained HTML file that uses the shared `style.css`, `screens.js`, `rk.css` and `rk.js`.
2. Draw **every page and every state**, plus one live clickable phone.
3. Put alternatives and groups on **one scrollable page**, not separate tabs or files to hop between.
4. Open it, tap every button, and screenshot every phone, in light and dark.
5. Compare all screens against each other for odd ones out.
6. Get the owner's approval **before** writing app code.

## 12. Building it in React Native

Primitives live in `mobile/src/design/`. Change them there so screens inherit Ring; do not style one screen by hand.

| Ring piece | Where |
|---|---|
| Card and label | `components/Card.tsx` (`GroupedCard` radius to 28, padding off for rows) |
| Row | `components/Row.tsx` (inside cards; name cut in the middle stays) |
| Sheet | `components/Sheet.tsx` (radius 32, handle 40×4, centred head) |
| Dialog, popup | `components/Dialog.tsx`, `components/Prompts.tsx` (centred, stacked buttons) |
| Choice | replace uses of `components/Segmented.tsx` with radio rows |
| Ring | new component with `react-native-svg` (`stroke-dasharray` as above) |
| Button, switch | `components/Button.tsx`, `components/Switch.tsx` |
| Empty and error states | `components/StateViews.tsx` |
| Icons | `lucide-react-native` |
| Tokens | `tokens.ts`, `theme.tsx`, `lumen.ts` |

Animate transform and opacity (and the ring's dash offset) only, and respect the system's reduce-motion setting. User-visible strings go through `i18n`.

## 13. Accessibility

- Touch targets at least 48.
- A row is one control to a screen reader: title, explanation, state (selected, on, off).
- Radio rows expose `radio` and `checked`; switches expose `switch`.
- The ring has a label saying the same as its middle and heading; it is never the only carrier of a state.
- Colour is never the only signal: red and amber states also change the icon and words.
- Popups use `alertdialog`, trap focus and return it on close.
- Text scales with the system size; rows grow, they do not clip.
- ink-3 on paper is close to the contrast limit at 13: if a label must be read to use the screen, use ink-2.

## 14. Rejected, do not bring back

- Blocking conditions drawn as ring states (they are popups).
- A Free up space page built differently from the others.
- A sheet that is a plain left-aligned list unlike the cards elsewhere.
- Segmented controls, anywhere.
- Different button styles for different states.
- Layouts shown on separate pages when they should be compared.
- Redesigns that only change colours.

## 15. Checklist before showing a screen

- [ ] Every action, setting, state and error from the list is there.
- [ ] At most one hero and one primary button.
- [ ] Title centred; blocks 12 apart; sides 16.
- [ ] Search and filter fields: 12 below, on every page that has one.
- [ ] Things and destinations have coloured icons (6.10).
- [ ] Buttons side by side are the same size.
- [ ] Under a popup or sheet: status bar, page and gesture bar the same dim, never twice.
- [ ] State pages: ring centre 45% down, the same on every one.
- [ ] All rows in cards; cards 28; nothing with sharp corners.
- [ ] Every choice is a radio row with its effect written.
- [ ] No segmented control, dropdown or stat tiles.
- [ ] Blocked action gives a popup, not a new page state.
- [ ] Dialog and sheet headings centred; dialog buttons stacked.
- [ ] Colour only where it means waiting or failure.
- [ ] Text: none unless needed; 5 words, 8 only if complex.
- [ ] Light, dark and reduced motion checked.
- [ ] Every screen compared with every other; no odd one.
