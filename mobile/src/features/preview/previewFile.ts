import { Directory, File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';

import { AgentApiError, ERR_CONNECTION, statusError } from '../../core/api/agentClient';
import type { Entry } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { fetchCancelNative, fetchToFileNative } from '../../core/native';
import { offlineDeps } from '../offline/offlineDeps';
import { keepOfflineCopy, restoreOfflineCopy } from '../offline/offlineBodies';
import { clientForHost } from '../../services';
import { hashKey } from '../../core/hash';
import { t } from '../../i18n';
import { previewExtension } from './previewKind';

// Size caps from preview_common.dart.
export const MAX_IN_MEMORY_PREVIEW_BYTES = 50 * 1024 * 1024;
export const MAX_AUDIO_PREVIEW_BYTES = 100 * 1024 * 1024;
/** Office files are unzipped and parsed in memory on the JS thread, so their cap is lower than for plain text. */
export const MAX_OFFICE_PREVIEW_BYTES = 30 * 1024 * 1024;
export const MAX_EDITABLE_BYTES = 5 * 1024 * 1024;
const PREVIEW_CACHE_MAX_BYTES = 256 * 1024 * 1024;

class TooLargeError extends Error {
  constructor(readonly size: number) {
    super(`File too large to preview (${size} bytes)`);
    this.name = 'TooLargeError';
  }
}

/** Cache file name: host, path and version (mtime + size) so an edited file is never served stale. */
function previewCacheName(hostId: string, e: Pick<Entry, 'path' | 'name' | 'modified' | 'size'>): string {
  const ext = previewExtension(e.name);
  return `${hashKey(`${hostId}@${e.path}@${e.modified ?? ''}@${e.size ?? ''}`)}${ext ? `.${ext}` : ''}`;
}

/** The file:// URI of this entry's finished copy in the preview cache, or null when it was never fetched. */
export function cachedPreviewUri(hostId: string, entry: Pick<Entry, 'path' | 'name' | 'modified' | 'size'>): string | null {
  const f = new File(cacheDir(), previewCacheName(hostId, entry));
  return f.exists ? f.uri : null;
}

let dir: Directory | null = null;
function cacheDir(): Directory {
  if (!dir) {
    dir = new Directory(Paths.cache, 'preview');
    dir.create({ idempotent: true, intermediates: true });
  }
  return dir;
}

/** Suffix the native fetch gives a download in progress; such files are not finished cache entries. */
const PARTIAL_SUFFIX = '.part';
export const isPartialFile = (uri: string) => uri.endsWith(PARTIAL_SUFFIX);

/** Deletes the oldest cache files until the cache is under 80% of its cap; a file that cannot be deleted stays counted. */
function evictIfNeeded(keep: string) {
  const files = cacheDir().list().filter((f): f is File => f instanceof File && f.uri !== keep && !isPartialFile(f.uri));
  let total = files.reduce((n, f) => n + (f.size ?? 0), 0);
  if (total <= PREVIEW_CACHE_MAX_BYTES) return;
  files.sort((a, b) => (a.modificationTime ?? 0) - (b.modificationTime ?? 0));
  for (const f of files) {
    if (total <= PREVIEW_CACHE_MAX_BYTES * 0.8) break;
    try {
      f.delete();
    } catch {
      continue;
    }
    total -= f.size ?? 0;
  }
}

const codeOf = (e: unknown) => (typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : '');

/** Plain path of a file:// URI, percent-decoded, as the native module takes it. */
export const localPath = (uri: string) => decodeURIComponent(uri.replace('file://', ''));

/** A native download that could not reach a paired computer, renamed so the message says it is offline; other errors pass through. */
export function offlineAware(e: unknown, hostId: string): unknown {
  return codeOf(e) === ERR_CONNECTION ? new AgentApiError(0, 'CONNECTION', t('connectionLostMessage'), e, undefined, hostId) : e;
}

/**
 * Fetches a file's bytes to the preview cache through the pinned native client and returns its
 * file:// URI. Refuses up front when the listed size exceeds [maxBytes], and the native side aborts
 * if the body grows past it anyway (a stale or hostile size never exhausts storage).
 */
export async function fetchPreviewFile(host: Host, entry: Entry, maxBytes: number, onCancel?: (cancel: () => void) => void): Promise<string> {
  if (entry.size != null && entry.size > maxBytes) throw new TooLargeError(entry.size);
  const file = new File(cacheDir(), previewCacheName(host.id, entry));
  const nativePath = localPath(file.uri);
  if (file.exists) {
    // Already fetched: make sure a pinned folder's file also has its offline copy.
    void keepOfflineCopy(offlineDeps, host, entry, nativePath, false);
    return file.uri;
  }
  const client = await clientForHost(host);
  const spec = client.downloadSpec(entry.path);
  const id = `p${hashKey(entry.path)}${Date.now().toString(36)}`;
  onCancel?.(() => void fetchCancelNative(id));
  let r;
  try {
    r = await fetchToFileNative(id, spec.url, spec.headers, spec.pin, nativePath, 60_000, maxBytes);
  } catch (e) {
    if (codeOf(e) === 'ERR_TOO_LARGE') throw new TooLargeError(entry.size ?? maxBytes + 1);
    if (codeOf(e) !== ERR_CONNECTION) throw e;
    // Host unreachable: a pinned folder's file opens from its encrypted offline copy.
    if (await restoreOfflineCopy(offlineDeps, host, entry, nativePath)) return file.uri;
    throw offlineAware(e, host.id);
  }
  if (r.status < 200 || r.status >= 300) throw statusError(r.status);
  evictIfNeeded(file.uri);
  void keepOfflineCopy(offlineDeps, host, entry, nativePath, true);
  return file.uri;
}

export type PreviewFileState =
  | { status: 'loading' }
  | { status: 'ready'; uri: string }
  | { status: 'tooLarge'; size: number }
  | { status: 'error'; error: unknown };

/** Loads [entry] into the preview cache while mounted (and [enabled]); cancels the fetch on unmount. */
export function usePreviewFile(host: Host, entry: Entry, maxBytes: number, enabled = true) {
  const [state, setState] = useState<PreviewFileState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    fetchPreviewFile(host, entry, maxBytes, (c) => (cancel.current = c)).then(
      (uri) => live && setState({ status: 'ready', uri }),
      (error) => live && setState(error instanceof TooLargeError ? { status: 'tooLarge', size: error.size } : { status: 'error', error }),
    );
    return () => {
      live = false;
      cancel.current?.();
      cancel.current = null;
    };
  }, [host, entry, maxBytes, enabled, attempt]);
  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);
  return { state, retry };
}
