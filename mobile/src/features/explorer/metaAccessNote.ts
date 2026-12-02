import { can, type DeviceGrants, type Entry, type FileCapability } from '../../core/api/models';

/** i18n keys of the notes the file sheet can show about actions it hides. */
export type MetaAccessNote = 'metaAccessBrowseOnly' | 'metaAccessNoDownload' | 'metaAccessNoModify' | 'metaAccessNoDelete';

/** The grants the file sheet gates its actions on. */
export const SHEET_GATED_ACTIONS = ['download', 'modify', 'delete', 'share'] as const satisfies readonly FileCapability[];
export type SheetGatedAction = (typeof SHEET_GATED_ACTIONS)[number];

/** Whether each gated action is allowed by [caps]; the sheet reads its gates only from here, so it cannot gate on a grant the notes ignore. */
export function sheetGates(caps: DeviceGrants | undefined): Record<SheetGatedAction, boolean> {
  return Object.fromEntries(SHEET_GATED_ACTIONS.map((a) => [a, can(caps, a)])) as Record<SheetGatedAction, boolean>;
}

/**
 * Why the file sheet is missing actions: the notes (as i18n keys) for what this phone's grants on the host deny.
 * A phone with none of the SHEET_GATED_ACTIONS grants gets one browse-only note; otherwise each hidden action
 * the sheet would offer for [entry] gets its own. Unknown grants (older agent, not loaded yet) give no notes,
 * matching `can`, which hides nothing then.
 */
export function metaAccessNotes(caps: DeviceGrants | undefined, entry: Entry): MetaAccessNote[] {
  if (caps === undefined) return [];
  const gate = sheetGates(caps);
  if (SHEET_GATED_ACTIONS.every((action) => !gate[action])) return ['metaAccessBrowseOnly'];
  const notes: MetaAccessNote[] = [];
  if (!entry.isDir && !gate.download) notes.push('metaAccessNoDownload');
  if (!gate.modify) notes.push('metaAccessNoModify');
  if (!gate.delete) notes.push('metaAccessNoDelete');
  return notes;
}
