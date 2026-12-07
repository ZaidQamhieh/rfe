import { Directory, File, Paths } from 'expo-file-system';

import { statusError } from '../../core/api/agentClient';
import type { Entry } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { fetchToFileNative, openFileExternal, shareFileExternal, shareFilesExternal } from '../../core/native';
import { clientForHost } from '../../services';
import { hashKey } from '../../core/hash';
import { cachedPreviewUri, localPath, offlineAware } from './previewFile';
import { mimeFromExtension } from './previewKind';

/** Largest file handed to another app; it is copied into the app cache first. */
const MAX_EXTERNAL_BYTES = 1024 * 1024 * 1024;

/** A file name that is safe on disk and readable to the receiving app: anything outside word characters, dots and dashes becomes `_`. */
export function safeFileName(name: string): string {
  const cleaned = name.replace(/[^\w.-]/g, '_').replace(/^\.+/, '').slice(-120);
  return cleaned === '' ? 'file' : cleaned;
}

/** MIME type for the receiving app: the agent's type without parameters, else guessed from the extension. */
export function externalMime(e: Pick<Entry, 'name' | 'mimeType'>): string {
  const base = e.mimeType?.split(';')[0].trim();
  return base ? base : mimeFromExtension(e.name);
}

/** An empty `cache/<folder>`, so only the latest hand-off stays on disk. */
function emptyFolder(folder: 'share' | 'open'): Directory {
  const dir = new Directory(Paths.cache, folder);
  dir.create({ idempotent: true, intermediates: true });
  for (const f of dir.list()) f.delete();
  return dir;
}

/** Downloads [entry] into [dir] under [name]. Returns the native path. */
async function copyInto(dir: Directory, host: Host, entry: Entry, name: string): Promise<string> {
  const file = new File(dir, name);
  const native = localPath(file.uri);
  // A file already on screen is handed over from its preview copy, so it works with the computer offline.
  const cached = cachedPreviewUri(host.id, entry);
  if (cached) {
    await new File(cached).copy(file);
    return native;
  }
  const spec = (await clientForHost(host)).downloadSpec(entry.path);
  const r = await fetchToFileNative(`x${hashKey(entry.path)}${Date.now().toString(36)}`, spec.url, spec.headers, spec.pin, native, 120_000, MAX_EXTERNAL_BYTES).catch((e: unknown) => {
    throw offlineAware(e, host.id);
  });
  if (r.status < 200 || r.status >= 300) throw statusError(r.status);
  return native;
}

const copyForHandOff = (host: Host, entry: Entry, folder: 'share' | 'open') => copyInto(emptyFolder(folder), host, entry, safeFileName(entry.name));

/** The one MIME type covering all of [mimes]: the shared type, else the shared family, else anything. */
export function commonMime(mimes: string[]): string {
  if (mimes.every((m) => m === mimes[0])) return mimes[0];
  const family = mimes[0].split('/')[0];
  return mimes.every((m) => m.split('/')[0] === family) ? `${family}/*` : '*/*';
}

/** Shares the file through the system share sheet; false when no app can take it. */
export async function shareEntry(host: Host, entry: Entry): Promise<boolean> {
  return shareFileExternal(await copyForHandOff(host, entry, 'share'), externalMime(entry));
}

/** Shares several files in one go. Two names that clean up to the same one are numbered. */
export async function shareEntries(host: Host, entries: Entry[]): Promise<boolean> {
  if (entries.length === 1) return shareEntry(host, entries[0]);
  const dir = emptyFolder('share');
  const used = new Set<string>();
  const paths: string[] = [];
  for (const e of entries) {
    let name = safeFileName(e.name);
    for (let n = 2; used.has(name); n++) name = `${n}_${safeFileName(e.name)}`;
    used.add(name);
    paths.push(await copyInto(dir, host, e, name));
  }
  return shareFilesExternal(paths, commonMime(entries.map(externalMime)));
}

/** Opens the file in another app; false when none can handle its type. */
export async function openEntryWith(host: Host, entry: Entry): Promise<boolean> {
  return openFileExternal(await copyForHandOff(host, entry, 'open'), externalMime(entry));
}
