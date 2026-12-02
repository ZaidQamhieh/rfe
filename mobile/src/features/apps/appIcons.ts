import { Directory, File, Paths } from 'expo-file-system';

import { fetchCancelNative, fetchToFileNative } from '../../core/native';
import type { Host } from '../../core/models/host';
import { clientForHost } from '../../services';
import { FetchQueue, MAX_CONCURRENT, type FetchSignal, type Request } from '../explorer/fetchQueue';
import { retryWhileBusy } from '../../core/busyRetry';
import { hashKey } from '../../core/hash';

/** A resolved app icon: the file uri of a cached PNG or SVG (null = the app has no usable icon). */
export type AppIcon = { kind: 'png' | 'svg'; uri: string };

/** Largest SVG file accepted; a bigger body is treated as junk and dropped. */
const MAX_SVG_BYTES = 512 * 1024;
/** Only the start of an SVG is inspected for the optional XML prolog / doctype / comments before `<svg`. */
const SVG_SNIFF_BYTES = 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ICON_CACHE_DIR = 'app-icons';
/** The download target; an SVG is moved to a `.svg` name afterwards so the image decoder treats it as SVG. */
const DOWNLOAD_EXT = 'icon';
const SVG_EXT = 'svg';

/** What a body is: a PNG (by its 8-byte signature), an SVG (text with an `<svg` tag after an optional prolog), or neither. */
export function classifyIcon(bytes: Uint8Array): 'png' | 'svg' | null {
  if (bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'png';
  const head = new TextDecoder().decode(bytes.subarray(0, SVG_SNIFF_BYTES)).replace(/^\uFEFF/, '');
  const rest = head.replace(/^\s*(<\?xml[^>]*\?>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*/i, '');
  return /^<svg[\s>/]/i.test(rest) ? 'svg' : null;
}

let dir: Directory | null = null;
function cacheDir(): Directory {
  if (!dir) {
    dir = new Directory(Paths.cache, ICON_CACHE_DIR);
    dir.create({ idempotent: true, intermediates: true });
  }
  return dir;
}

const resolved = new Map<string, AppIcon>(); // key -> icon (in-memory index)
const queue = new FetchQueue<AppIcon | null>(MAX_CONCURRENT, null);

/** Reads and classifies a downloaded file; a PNG keeps its file, an SVG is kept under a `.svg` name, anything else is deleted. */
async function readIcon(file: File, svgFile: File): Promise<AppIcon | null> {
  const bytes = await file.bytes();
  const kind = classifyIcon(bytes);
  if (kind === 'png') return { kind: 'png', uri: file.uri };
  if (kind === 'svg' && bytes.length <= MAX_SVG_BYTES) {
    if (file.uri !== svgFile.uri) {
      svgFile.write(bytes);
      file.delete();
    }
    return { kind: 'svg', uri: svgFile.uri };
  }
  file.delete();
  return null;
}

async function load(host: Host, appId: string, key: string, signal: FetchSignal): Promise<AppIcon | null> {
  const name = hashKey(key);
  const file = new File(cacheDir(), `${name}.${DOWNLOAD_EXT}`);
  const svgFile = new File(cacheDir(), `${name}.${SVG_EXT}`);
  if (svgFile.exists) return readIcon(svgFile, svgFile);
  if (file.exists) return readIcon(file, svgFile);
  const client = await clientForHost(host);
  const id = `${name}-${Date.now().toString(36)}`;
  signal.onAbort(() => void fetchCancelNative(id));
  const r = await retryWhileBusy(signal, () => {
    const spec = client.appIconSpec(appId);
    return fetchToFileNative(id, spec.url, spec.headers, spec.pin, file.uri.replace('file://', ''));
  });
  if (!r) return null;
  if (r.status >= 200 && r.status < 300) return readIcon(file, svgFile);
  if (file.exists) file.delete();
  return null; // 404 no icon, 403 not allowed, or any other failure: keep the generic icon
}

export const appIcons = {
  /** Requests an app's icon (null = none or unavailable; never rejects for an HTTP status). Cancel when the view goes away. */
  request(host: Host, appId: string): Request<AppIcon | null> {
    const key = `${host.id}@${appId}`;
    const known = resolved.get(key);
    if (known) return { promise: Promise.resolve(known), cancel: () => undefined };
    const req = queue.request(key, (signal) => load(host, appId, key, signal));
    return {
      cancel: req.cancel,
      promise: req.promise.then((icon) => {
        if (icon) resolved.set(key, icon);
        return icon;
      }),
    };
  },
};
