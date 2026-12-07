import { FontFamily } from './tokens';

/**
 * Nameplate metrics, in real dp straight from design/mobile-redesign/style.css (the mockup phone is 412 px wide for a
 * 412 dp screen, so one mockup px is one dp). The file keeps its Lumen-era name and export names for the importers.
 */

/** Text presets named after the roles the old Lumen file had, now carrying the Nameplate sizes. */
export const LumenType = {
  /** `.empty h5`, `.plate .name`: 22/28 500 */
  pageTitle: { fontSize: 22, lineHeight: 28, fontFamily: FontFamily.medium },
  /** `.note`, `.sheet p.lede`: 14/20 */
  caption: { fontSize: 14, lineHeight: 20, fontFamily: FontFamily.regular },
  /** `.plate .name`: 22/28 500 */
  hostName: { fontSize: 22, lineHeight: 28, fontFamily: FontFamily.medium },
  /** `.bar h3`: 20/28 500 */
  appbar: { fontSize: 20, lineHeight: 28, fontFamily: FontFamily.medium },
  /** `.sec`: 14/20 500, sentence case */
  sectionLabel: { fontSize: 14, lineHeight: 20, fontFamily: FontFamily.medium },
  /** Sheet and dialog title: 20/28 500 */
  title: { fontSize: 20, lineHeight: 28, fontFamily: FontFamily.medium },
  /** Row title: 15/20 500 */
  rowTitle: { fontSize: 15, lineHeight: 20, fontFamily: FontFamily.medium },
  /** `.t2`: 14/20 */
  meta: { fontSize: 14, lineHeight: 20, fontFamily: FontFamily.regular },
  /** A file name in a list: 15/20 400 */
  name: { fontSize: 15, lineHeight: 20, fontFamily: FontFamily.regular },
  /** `.chip`: 14/20 500 */
  pill: { fontSize: 14, lineHeight: 20, fontFamily: FontFamily.medium },
  /** Button: 16/20 500 */
  action: { fontSize: 16, lineHeight: 20, fontFamily: FontFamily.medium },
  /** `.nav a`: 13/16 500 */
  dock: { fontSize: 13, lineHeight: 16, fontFamily: FontFamily.medium },
  /** `.keycap`, `.nav .n`, `.dur`: 12/16 mono 500 */
  monoSmall: { fontSize: 12, lineHeight: 16, fontFamily: FontFamily.monoMedium },
  /** `.code i`: 24/28 mono 500 */
  monoCode: { fontSize: 24, lineHeight: 28, fontFamily: FontFamily.monoMedium },
  /** Ring figure: mono 500 30/40 */
  ringFigure: { fontSize: 30, lineHeight: 40, fontFamily: FontFamily.monoMedium },
  /** Row explanation, note, ring caption: 13/18 */
  note: { fontSize: 13, lineHeight: 18, fontFamily: FontFamily.regular },
  /** Group label above a card: 13/16 500 */
  groupLabel: { fontSize: 13, lineHeight: 16, fontFamily: FontFamily.medium },
  /** Path and size: mono 12/18 */
  path: { fontSize: 12, lineHeight: 18, fontFamily: FontFamily.mono },
} as const;

/** Radii and sizes from the same CSS, in dp. */
export const LumenSize = {
  cardRadius: 28,
  tileRadius: 12,
  buttonRadius: 999,
  pillRadius: 999,
  dockRadius: 0,
  dockItemRadius: 16,
  /** `.nav`: 76 high. */
  dockHeight: 76,
  /** Primary pill 52, dialog pill 44, small outline pill 36. */
  actionHeight: 52,
  actionHeightDialog: 44,
  actionHeightSmall: 36,
  footerActionHeight: 52,
  /** `.row .lead`: 40x40. */
  appIconTile: 40,
  cardPadding: 16,
  /** `.row`: min height 64, 16 side padding, 16 gap. */
  rowMinHeight: 64,
} as const;
