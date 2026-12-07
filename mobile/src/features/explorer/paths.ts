// Path helpers ported from explorer_state.dart. Hosts can be POSIX (`/`) or Windows (`C:\`); the
// separator of the path in hand is always preserved (PR-66).

import { sortFieldLabelKey, type SortField } from '../../core/models/sort';
import { t } from '../../i18n';

/** The visible name of a sort field ("Name", "Size", "Date", "Type"). */
export const sortFieldLabel = (f: SortField) => t(sortFieldLabelKey[f]);

const SEP_RE = /[/\\]/;
const POSIX_SEP_RE = /\//;

/** The drive prefix (`C:`) of [path], or null when it has none. */
export function driveOf(path: string): string | null {
  const m = /^[A-Za-z]:/.exec(path);
  return m ? m[0] : null;
}

/** A Windows path has a drive prefix (`C:`) or is a UNC share (`\\host\share`); any other path is POSIX, whose names may hold a backslash. */
function isWindowsPath(path: string): boolean {
  return driveOf(path) !== null || path.startsWith('\\\\');
}

/** Final path component, split on the separators of the path's own style. */
export function basenameOf(path: string): string {
  const parts = path.split(isWindowsPath(path) ? SEP_RE : POSIX_SEP_RE).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/** Splits a name into stem and extension (with its dot). A leading or trailing dot belongs to the stem. */
export function splitNameExt(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

/** `photo.jpg` -> `photo (1).jpg` -> `photo (2).jpg`; dotfiles/extensionless names get the suffix at the end. */
export function dedupedName(name: string, existing: ReadonlySet<string>): string {
  if (!existing.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const hasExt = dot > 0 && dot < name.length - 1;
  const base = hasExt ? name.slice(0, dot) : name;
  const ext = hasExt ? name.slice(dot) : '';
  let n = 1;
  let candidate: string;
  do {
    candidate = `${base} (${n})${ext}`;
    n++;
  } while (existing.has(candidate));
  return candidate;
}

/** Display name for a folder path, or "Root" for a filesystem root. */
/** True for a filesystem root: "/" or a drive such as "C:\". */
export const isFsRoot = (path: string): boolean => {
  const drive = driveOf(path);
  return path === '/' || (drive !== null && (path === drive || path === `${drive}\\`));
};

export function folderLabel(path: string): string {
  if (isFsRoot(path)) return t('rootFolderLabel');
  const name = basenameOf(path);
  return name === '' ? path : name;
}

/** Breadcrumb label: the root crumb shows the root folder's name (never a lone "/"), the rest their last segment. */
export const crumbLabel = (stack: string[], index: number): string => {
  if (index === 0) return stack[0] ? folderLabel(stack[0]) : '/';
  const path = stack[index];
  // A backslash separates names only in a Windows path; on Linux it is part of a name.
  return path.split(isWindowsPath(path) ? SEP_RE : POSIX_SEP_RE).pop() ?? '';
};

/** Comparable form of a path: forward slashes, no trailing slash, lower-cased when [lowerCase] (case-insensitive drive matching). */
export function comparablePath(p: string, lowerCase = false): string {
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return lowerCase ? s.toLowerCase() : s;
}

/** The path's separator: a backslash for a Windows path that uses one, else a slash. */
function sepOf(path: string): string {
  return isWindowsPath(path) && path.includes('\\') ? '\\' : '/';
}

/** The prompt submits trimmed text, so a name counts as unchanged when it matches the current name trimmed. */
export function isSameName(current: string, submitted: string): boolean {
  return submitted === current.trim();
}

export function renameDestination(oldPath: string, newName: string): string {
  return joinRemotePath(parentDirOf(oldPath), newName);
}

/** Parent directory of [path], keeping its separator style; the root's parent is the root. */
export function parentDirOf(path: string): string {
  const sep = sepOf(path);
  const idx = path.lastIndexOf(sep);
  if (idx <= 0) return sep;
  const parent = path.slice(0, idx);
  // The parent of C:\x is the drive root C:\ (a bare C: means the current folder on that drive).
  return driveOf(parent) === parent ? `${parent}${sep}` : parent;
}

export function joinRemotePath(dir: string, name: string): string {
  const sep = sepOf(dir);
  if (dir === '' || dir === sep) return `${sep}${name}`;
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/** The non-empty components of a Windows path, split on either separator. */
const windowsParts = (path: string): string[] => path.replaceAll('/', '\\').split('\\').filter(Boolean);

/** `/home/x/Storage` -> ['/', '/home', '/home/x', '/home/x/Storage']; `C:\a\b` -> ['C:\', 'C:\a', 'C:\a\b']; `\\host\share\a` -> ['\\host\share\', '\\host\share\a']. */
export function buildPathStack(path: string): string[] {
  if (isWindowsPath(path)) {
    const parts = windowsParts(path);
    // A UNC share root is host and share together; a drive root is the drive alone.
    const unc = driveOf(path) === null;
    const rootLen = unc ? 2 : 1;
    let cur = `${unc ? '\\\\' : ''}${parts.slice(0, rootLen).join('\\')}`;
    const stack = [`${cur}\\`];
    for (const p of parts.slice(rootLen)) {
      cur = `${cur}\\${p}`;
      stack.push(cur);
    }
    return stack;
  }
  const stack = ['/'];
  let cur = '';
  for (const p of path.split('/').filter(Boolean)) {
    cur = `${cur}/${p}`;
    stack.push(cur);
  }
  return stack;
}

/** Whether two spellings name one folder: trailing separators never count, and Windows ignores case and slash direction. */
export function isSameFolder(a: string, b: string): boolean {
  const last = (p: string) => buildPathStack(p).at(-1) ?? p;
  const [x, y] = [last(a), last(b)];
  return isWindowsPath(b) ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** Folder that contains [entryPath] (the path itself when it has no parent). */
export function parentPathOf(entryPath: string): string {
  const stack = buildPathStack(entryPath);
  return stack.length >= 2 ? stack[stack.length - 2] : entryPath;
}

/** Deep-link stack that starts at [rootPath]; a path outside the jail stays at the jail root. */
export function buildPathStackWithinRoot(rootPath: string, path: string): string[] {
  const pathStack = buildPathStack(path);
  const rootStack = buildPathStack(rootPath);
  const root = rootStack[rootStack.length - 1];
  const win = root.includes('\\');
  const idx = pathStack.findIndex((c) => (win ? c.toLowerCase() === root.toLowerCase() : c === root));
  return idx < 0 ? [rootPath] : [rootPath, ...pathStack.slice(idx + 1)];
}
