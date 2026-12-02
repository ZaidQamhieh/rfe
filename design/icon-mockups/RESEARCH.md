# How professionals make logos and app icons look attractive

Researched 2026-11-09. Sources at the end; most are design blogs, so the
platform rules (Android, Apple, Material) were checked against the official pages.

## How human icon designers actually work (third pass)

The first two passes leaned on generic blog advice from 2015 to 2017. This pass looks at what working
designers do and say about real icons. Reddit (every route returned 403) and Instagram (needs a logged-in
browser) could not be reached from this machine.

**Primary material**
- GNOME's public icon-review tracker (`Teams/Design/app-icon-requests`): about 220 comments on 10 recent
  reviews (2025-11 to 2026-09), mostly from Jakub Steiner (`jimmac`) and the designer `gnoman`, who redraw
  developers' icons.
- Finished icons of comparable apps on Flathub: Pika Backup, Disk Usage Analyzer, Mission Center,
  Connections, LocalSend, Fragments, Authenticator, Flatseal.
- Max Rudberg's write-up on his app-icon process; Steiner's 2023 GUADEC talk; the GNOME HIG on app icons;
  Tubik Studio's Huawei EMUI case study.
- Current platforms: Apple Liquid Glass and Icon Composer (2025), Google's 2026 app-icon redesign.

| What they do | Their words | Applied in `designers/` |
|---|---|---|
| Depth = flat top + darker front, nothing else | GNOME HIG: "combining the 'top' and 'front' of the object", front "not taller than 2 detail units" | Each drive is a solid slab with a 16-unit front (g1-g8), instead of a flat diamond over a chevron line. |
| Keep the top flat; tone shading down | Steiner: "large surfaces on top should remain fairly flat"; HIG: "Straight surfaces should have flat colors" | No shading on the top faces; gradient only as a faint tint (g5). |
| Stacked objects, separated by gaps | Pika Backup's icon is three discs, each showing only its front | Drives cut apart by a 9-unit gap; g4 tries three drives. |
| Avoid strokes; open or thin shapes look small | Steiner: "shy away from strokes"; an open glyph "might make it look smaller than a typical app icon" | Arcs thicker (22-28); g3 drops to one arc and enlarges the drives. |
| Dark-on-dark needs an edge light | Steiner (Vinyl review): "the edge highlight could be added" | g2, g5 and g8 add a thin light edge between top and front. |
| A detail belongs where the real object has it | Huawei case: the red dot "wasn't just for decoration" | The green LED sits on the drive's front, where a real drive light is; in one colour it is a cut-out. |
| Colours from one hue ramp | gnoman's teal ramp: `#00cccc #0ab3bb #139caa #1a8799 #005f76` | One blue ramp from `#13285C` to `#D6E4FF` around the seed `#4C8DFF`. |
| Test in context, try the inverse | Rudberg: "continuously try an app icon in its context"; his white-on-yellow icon "didn't stand out", so he inverted it | Every card shows a home-screen row; g6 is the inverted blue tile. |
| Gradients softly | Huawei: "softly, like seasoning"; Google 2026: shift the brand colour's hue 20-40° | g5: a faint blue-to-indigo tint over the mark. |
| Flat layered art for platforms that add light | Icon Composer: "Structure your artwork in layers"; the system adds highlights | Drives, arcs and LED are separate shapes, ready to export as layers. |

**What the tests showed**
- **Context:** among colourful icons, the black-tile icon reads smaller and darker than its neighbours.
  The blue tile (g6) sits with them most naturally.
- **One colour:** the solid drives keep the gap between them. The front LED survives only as a cut-out,
  which g1-g6 and g8 now have.
- **Rejected:** a geometrically "correct" detail can hurt legibility. Watt's case study found that
  "Geometric fidelity and icon legibility turned out to be different optimization targets".

Sources: <https://gitlab.gnome.org/Teams/Design/app-icon-requests>,
<https://developer.gnome.org/hig/guidelines/app-icons.html>, <https://blog.maxrudberg.com/appicons/>,
<https://jimmac.pages.gitlab.gnome.org/riga-2023-jack-of-all-trades/>,
<https://blog.tubikstudio.com/case-study-huawei-icon-design/>,
<https://www.createwithswift.com/crafting-liquid-glass-app-icons-with-icon-composer/>,
<https://pixso.net/articles/google-icon-redesign/>, <https://neonwatty.com/posts/foil-icon-design-claude-code/>,
Flathub app pages (`flathub.org/api/v2/appstream/<app id>`).

## Practical advice from "how to make my logo look professional" articles

Second pass, 2026-11-09, from how-to articles rather than platform specs. Read in full:
applypixels (Michael Flarup, 2015; Smashing Magazine 2017 is the same article), Kittl
(2026) and Logofai (2026). Seen in search results only: Venngage, Wix, Figma, Creative
Bloq, SVGator and r/logodesign threads.

| Advice | Quote | What it means for the RFE icon |
|---|---|---|
| One object, then strip | "Try removing details from your icon until the concept starts to deteriorate." | Remove the drive lights and slab edge one at a time; keep only what the 24 px version misses. |
| One special element | r/logodesign: one focal detail, the rest kept plain | The green LED is the one special thing; arcs and layers stay plain blue. |
| Sketch from memory | "if you can't sketch it from memory, it's too complex." | Two diamonds plus two arcs passes; a third layer or a keyhole would not. |
| Black first | "Test the entire logo in black before refining the color palette." | Render the mark in solid black: the layers must stay separate by gaps alone. |
| 1-2 colours | Professional: "1–2, works in plain black"; amateur: "4+ colors, breaks in grayscale." | Two blues plus the green LED is the limit; no fourth colour. |
| Effects fight each other | "Choose the strongest device"; shadows, bevels and gradients compete | Pick one depth device: the soft shadow on the lower layer **or** a top-edge tint, not both plus a slab edge. |
| Shadows that vanish | "a drop shadow that disappears in print" is an amateur tell | The shadow must be decoration only; the icon must read fully without it. |
| Small-size test | "Reduce the symbol to roughly 24 or 32 pixels and examine whether its main shape remains distinct." | Already in the gallery (64, 40, 24 px); judge every variant at 24 px first. |
| Three-way test | "shrink it to 32 pixels, print it in grayscale, and place it on a busy photo background." | Add a wallpaper-photo and grayscale preview to the gallery. |
| Optical centring | "Elements are aligned, evenly spaced and optically centered." | Centre the mark by eye, not by its box: the arcs make it top-heavy, so it may need to sit slightly lower. |
| Real-size check | "Working on a 1024 x 1024px canvas can be deceptive." | Check the icon on a phone home screen, not only in the browser gallery. |
| Match the app | "keep the colour palette of your interface and icon in line." | Seed blue #4C8DFF and online green #34D399 come from the app's Lumen tokens. |
| Avoid generic motifs | "the world doesn't need another checkmark icon"; compare "with ten competitors" | Stacked-layer and wifi-arc marks are common (cloud, storage and network apps). Compare against file-manager and sync app icons before settling. |
| No name in the icon | "Your company logo and name in a square is never a good solution." | Keep "RFE" letters out of the icon. |

Gaps: none of these articles gives concrete lighting, gradient or shadow values; they
only warn about overuse. The Material lighting rules below are the only concrete
guidance found on depth.

## What the professionals do

1. **One idea, few elements.** Strong marks leave out the literal object (McDonald's
   shows no food, Nike no shoe). Use a few active elements and generous empty space.
   Test: you can describe the logo to a stranger in one sentence.
2. **Black and white first.** Design in solid black on white, then add colour. If two
   shapes are told apart only by a slight shade difference, they merge into one blob in
   one colour. Shapes must be separated by gaps or outlines, not by tone alone.
3. **Squint and shrink tests.** Blur or squint until the details go: a clear silhouette
   must remain. Then check it at about 1 inch, and at 16x16 px (a favicon). Set the
   minimum size a little above the point where gaps start to close up.
4. **Grids help, the eye decides.** Build on a grid or keyline shapes, then correct by
   eye. Round shapes must overshoot flat ones (about 1 to 4 %) to look the same size.
   Construction circles do not rescue a weak idea.
5. **Two colours plus one accent.** Most top brands use one or two colours. A common
   split is about 60 % main, 30 % second, 10 % accent. Fewer colours are easier to own.
6. **Depth, but restrained.** In 2026 the base is still flat; depth is added in small
   doses (soft shadow, a little lighting). Heavy realism looks dated and breaks at small
   sizes.
7. **Material lighting rules (Google product icons).** Shapes are lit like paper by a
   light from the upper left: a soft tint fading from upper left to lower right, a tint
   on the **top edge only**, and shadows cast downward. Shapes stay geometric and are
   never skewed or warped. Tint, shade and shadow colours are adjusted to the colour
   behind them.
8. **Dark and tinted versions.** Apple: a good icon stays recognisable with another tint
   and background. Dark versions are more muted, and fine detail looks messy on dark
   backgrounds, so simplify rather than add.
9. **Android adaptive icons.** The canvas is 108x108 dp, but only the central 66 dp
   circle is never cropped by a phone maker's mask shape. The mark must sit inside it;
   the background fills the rest. Test against several mask shapes (circle, squircle,
   rounded square).

## What this means for the RFE icon (mockup 13, seed blue, green LED)

- **Fits the rules:** one idea (stacked drives sending a signal), shapes separated by
  gaps rather than tone, two blues plus a green accent.
- **The two-tone halves were the wrong kind of depth:** Material lights the top edge
  and casts shadows; it does not split a shape into a light and a dark half. The owner
  reached the same verdict. Next try: a thin lighter tint on the top edge of the slab,
  plus the soft cast shadow already on the lower layer.
- **The LED is a colour-only detail:** in a one-colour (themed or tinted) icon it
  disappears. Fine as an accent, but the mark must work without it.
- **Too big for Android's safe zone:** at 1.45x the mark is about 80 % (84 % with the LED slab) of the icon's
  height, beyond the 61 % (66/108) circle. The adaptive and monochrome Android layers
  need the mark scaled to roughly three-quarters of its current size; the square desktop and store
  icon can stay at 1.45x.
- **Small-size check:** the slab edge and the drive lights vanish at 24 px. Keep them
  as large-size detail only; the silhouette (two layers plus two arcs) carries the icon.
- **Optical balance:** the arcs (round) should overshoot slightly against the flat
  edges of the stack; check by eye at large size.

## Sources

- Practical how-to articles: <https://applypixels.com/blog/how-to-design-better-app-icons>,
  <https://www.smashingmagazine.com/2017/01/designing-better-app-icons/>,
  <https://www.kittl.com/blogs/what-are-common-mistakes-in-logo-design-dsi/>,
  <https://logofai.com/blog/what-makes-a-logo-look-professional/>
  (Design Shack's "fix bad logo design" returned 403; Logofury's certificate had expired)

- Simplicity, memorability, scalability: <https://www.vistaprint.com/hub/principles-of-logo-design>,
  <https://abitgamey.substack.com/p/seven-principles-of-logo-design>, <https://piktochart.com/blog/elements-of-a-good-logo/>
- Black and white first, squint and size tests: <https://inkbotdesign.com/logo-testing>,
  <https://cursa.app/en/page/logo-design-foundations-scalability-and-legibility-checks>,
  <https://trillioncreative.com/does-your-logo-pass-piccolino-test/>
- Grids, overshoot, optical corrections: <https://branding-toolbox.pages.dev/topics/logo-design/logo-construction>,
  <https://brainy.ink/paper/glossary/logo-refinement>, <https://kreafolk.com/blogs/articles/common-mistakes-grid-logo-design>,
  <https://digitalsynopsis.com/design/circles-in-logo-design/>, <https://logogeek.uk/?p=2617>
- Sketching and negative space: <https://cursa.app/en/page/logo-design-foundations-sketching-for-strong-marks>,
  <https://www.paulrand.design/life/books-articles/books/2019-inspiration-and-process-in-design.html>
- Colour count: <https://www.kittl.com/blogs/how-many-colors-to-use-in-a-logo/>,
  <https://www.snapper.studio/blog/choosing-brand-colours>
- Depth trends 2026: <https://www.manypixels.co/blog/post/the-key-trends-in-icon-design-in-2022>,
  <https://clay.global/blog/skeuomorphism-ui>, <https://www.creativebloq.com/design/logos-icons/these-logo-design-trends-will-define-2026>
- Material product icons (lighting, keylines): <https://m2.material.io/design/iconography>,
  <https://m1.material.io/style/icons.html>, <https://applypixels.com/blog/designing-android-product-icons>
- Android adaptive icons: <https://developer.android.com/guide/practices/ui_guidelines/icon_design_adaptive.html>,
  <https://medium.com/google-design/515af294c783>
- Apple dark and tinted icons: <https://www.createwithswift.com/preparing-your-app-icon-for-dark-and-tinted-appearance/>,
  <https://developer.apple.com/design/human-interface-guidelines/dark-mode.md>
