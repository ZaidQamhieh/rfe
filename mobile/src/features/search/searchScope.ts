import { t } from '../../i18n';
import { basenameOf, isFsRoot, parentDirOf } from '../explorer/paths';
import { SIZE_PRESETS, CATEGORY_LABEL, type SearchFilters } from './searchLogic';

/** The words on the scope chips of the search screen. `folder` is null when the search was opened at a computer's top level (no folder to narrow to). */
export type ScopeLabels = { computer: string; folder: string | null; type: string; size: string };

/** Whether [path] is a top-level place (empty, "/", or a drive such as "C:\") where a "this folder" chip would only repeat the computer chip. */
/** Also a drive root written with forward slashes ("C:/"), which is read as "C:\" here. */
export const isTopLevel = (path: string) => path === '' || isFsRoot(path) || isFsRoot(path.replace(/\//g, '\\'));

/** Chip words for the current filters: the computer's name, the folder's name, "Any type" / the one type / "N types", and the size preset. */
export function scopeLabels(filters: Pick<SearchFilters, 'categories' | 'size'>, hostLabel: string, folderName: string, currentPath: string): ScopeLabels {
  const n = filters.categories.length;
  const type = n === 0 ? t('searchTypeAny') : n === 1 ? t(CATEGORY_LABEL[filters.categories[0]]) : t('searchTypeMany', { count: n });
  const preset = SIZE_PRESETS.find((p) => p.key === filters.size);
  return { computer: hostLabel, folder: isTopLevel(currentPath) ? null : folderName, type, size: preset ? t(preset.label) : t('searchSizeAny') };
}

/** The name of the folder a result sits in ("Documents" for /home/a/Documents/x.pdf); empty when that folder is the top level, where a name would only say "Root". */
export function parentFolderName(path: string): string {
  const parent = parentDirOf(path);
  return isTopLevel(parent) ? '' : basenameOf(parent);
}

/** Where the results come from, as a phrase for "N found on …" and "Nothing called … on …": the folder's name when searching from it, else the computer's. */
export function scopePhrase(fromHere: boolean, labels: ScopeLabels): string {
  return fromHere && labels.folder ? labels.folder : labels.computer;
}
