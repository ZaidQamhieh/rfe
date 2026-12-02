// Pure helpers for renaming a multi-selection; ported from batch_rename.dart.
import { splitNameExt } from './paths';

export { splitNameExt };

export type BatchRenameMode = 'pattern' | 'findReplace';

const NUMBER_PLACEHOLDER = '{n}';

/**
 * New basenames for [names], same length and order, numbered from [startNumber] with zero padding to the width of the
 * largest number. `{n}` in the base marks where the number goes, otherwise it is appended after a space; each keeps its extension.
 */
export function numberedNames(o: { names: string[]; base: string; startNumber: number }): string[] {
  const { names, base, startNumber } = o;
  const width = String(startNumber + names.length - 1).length;
  return names.map((name, i) => {
    const number = String(startNumber + i).padStart(width, '0');
    const stem = base.includes(NUMBER_PLACEHOLDER) ? base.split(NUMBER_PLACEHOLDER).join(number) : `${base === '' ? 'file' : base} ${number}`;
    return `${stem}${splitNameExt(name).ext}`;
  });
}

/** New basenames for [names], same length and order: every occurrence of [find] is replaced by [replace]; an empty find is a no-op. */
export function findReplaceNames(o: { names: string[]; find: string; replace: string }): string[] {
  const { names, find, replace } = o;
  return find === '' ? [...names] : names.map((n) => n.split(find).join(replace));
}

/** Both modes in one call: pattern mode numbers (see [numberedNames]), find/replace substitutes (see [findReplaceNames]). */
export function computeBatchRenames(o: { names: string[]; mode: BatchRenameMode; base?: string; startNumber?: number; find?: string; replace?: string }): string[] {
  const { names, mode, base = '', startNumber = 1, find = '', replace = '' } = o;
  if (mode === 'findReplace') return findReplaceNames({ names, find, replace });
  return numberedNames({ names, base, startNumber });
}
