import { dedupedName } from '../explorer/paths';

export type Picked = { name: string; uri: string; size?: number };
export type UploadItem = { source: Picked; targetName: string; overwrite: boolean };
export type Resolution = 'keepBoth' | 'overwrite' | 'skip';

/** The last part of [path], split on either slash. */
export function fileNameOf(path: string): string {
  return path.split(/[/\\]/).pop() ?? '';
}

/** A picked file name that cannot climb out of the destination folder. */
export function cleanUploadName(name: string): string {
  const base = fileNameOf(name);
  const cleaned = base.replace(/[\u0000-\u001f]/g, '').replace(/^\.+$/, '').trim();
  return cleaned === '' ? 'file' : cleaned.slice(-200);
}

/**
 * The name and overwrite flag for one picked name, or null to skip it. [taken] and [overwritten] are the names already
 * handed out in this pick and are updated here.
 */
export function planUploadName(name: string, colliding: ReadonlySet<string>, resolution: Resolution, taken: Set<string>, overwritten: Set<string>): { targetName: string; overwrite: boolean } | null {
  const exists = colliding.has(name);
  if (exists && resolution === 'skip') return null;
  if (exists && resolution === 'overwrite' && !overwritten.has(name)) {
    overwritten.add(name);
    return { targetName: name, overwrite: true };
  }
  // Not colliding with the folder, or keep both: pick a free name, counting names already handed out.
  const targetName = exists || taken.has(name) ? dedupedName(name, taken) : name;
  taken.add(targetName);
  return { targetName, overwrite: false };
}

/**
 * Decides the host-side name and overwrite flag for each picked file. Names that already exist in the folder follow
 * [resolution]; names repeated within the pick are always kept apart so two picks never race for one target (only the first
 * of several picks with an overwritten name replaces it).
 */
export function planUploads(picked: Picked[], colliding: ReadonlySet<string>, resolution: Resolution): UploadItem[] {
  const taken = new Set<string>(colliding);
  // Colliding names already given to one pick for overwriting: a later pick of the same name must not overwrite it too.
  const overwritten = new Set<string>();
  const out: UploadItem[] = [];
  for (const source of picked) {
    const plan = planUploadName(cleanUploadName(source.name), colliding, resolution, taken, overwritten);
    if (plan) out.push({ source, ...plan });
  }
  return out;
}

/**
 * The upload to queue again once the owner has chosen: the name to use on the computer and whether to overwrite, or null
 * for Skip. `taken` is every name already in that folder (the clashing one included); Keep both picks the next free "(1)" name.
 */
export function planClashResolution(name: string, resolution: Resolution, taken: ReadonlySet<string>): { targetName: string; overwrite: boolean } | null {
  const colliding = new Set(taken);
  colliding.add(name);
  return planUploadName(cleanUploadName(name), colliding, resolution, new Set(colliding), new Set());
}
