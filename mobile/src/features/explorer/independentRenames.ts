import { seenOf, type ChangeSpec } from '../transfers/pendingChanges';
import type { ExplorerState } from './explorerStore';
import { invalidNameReason } from './nameValidation';
import { renameDestination } from './paths';

/**
 * A batch rename as separate queued renames, or null when it cannot be one: a name is invalid, a file is not listed, or
 * a new name is used twice or is another chosen file's old name (that order only the live two-phase rename handles).
 */
export function independentRenames(entries: ExplorerState['entries'], paths: string[], newNames: string[]): ChangeSpec[] | null {
  const specs: ChangeSpec[] = [];
  const targets = new Set<string>();
  for (const [i, path] of paths.entries()) {
    const entry = entries.find((e) => e.path === path);
    if (!entry || invalidNameReason(newNames[i])) return null;
    const to = renameDestination(path, newNames[i]);
    if (to === path) continue;
    if (targets.has(to) || paths.includes(to)) return null;
    targets.add(to);
    specs.push({ kind: 'rename', path, to, seen: seenOf(entry) });
  }
  return specs;
}
