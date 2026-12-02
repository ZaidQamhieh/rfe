import { Directory, File, Paths } from 'expo-file-system';

import type { Entry } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { cachedPreviewUri } from '../preview/previewFile';
import { transfers } from '../../core/native';
import { newTransferId } from './transferId';
import { currentAddress, toPath } from './enqueueUploads';
import { fileNameOf } from './uploadPlan';

/** Saves an entry whose preview copy is on the phone into the downloads folder without the computer; false when there is no such copy. */
export async function saveFromPreviewCache(host: Host, entry: Entry): Promise<boolean> {
  const cached = cachedPreviewUri(host.id, entry);
  if (!cached) return false;
  const own = new Directory(new Directory(Paths.document, 'downloads'), newTransferId('d'));
  own.create({ idempotent: true, intermediates: true });
  await new File(cached).copy(new File(own, fileNameOf(entry.path) || 'file'));
  return true;
}

/**
 * Queues durable native downloads of [paths] into the app's downloads folder (public Downloads via
 * MediaStore is rfe-bvw.7). Uses the route the client last reached the host on.
 */
export async function enqueueDownloads(host: Host, paths: string[]): Promise<string[]> {
  const dir = new Directory(Paths.document, 'downloads');
  dir.create({ idempotent: true, intermediates: true });
  const address = await currentAddress(host);
  const ids: string[] = [];
  for (const p of paths) {
    const name = fileNameOf(p) || 'file';
    // A folder per transfer keeps the file's own name while two downloads of one file never share a partial file.
    const id = newTransferId('d');
    const own = new Directory(dir, id);
    own.create({ idempotent: true, intermediates: true });
    // Not File.uri: on Android it runs the name through java.net.URI, which throws on a "[" or "]".
    const dest = `${toPath(own.uri).replace(/\/+$/, '')}/${name}`;
    await transfers.enqueue(id, host.id, address, p, dest);
    ids.push(id);
  }
  return ids;
}
