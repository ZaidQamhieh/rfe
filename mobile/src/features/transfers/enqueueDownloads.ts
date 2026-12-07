import { Directory, File, Paths } from 'expo-file-system';

import type { Entry } from '../../core/api/models';
import { ignoreError } from '../../core/log';
import type { Host } from '../../core/models/host';
import { cachedPreviewUri } from '../preview/previewFile';
import { transfers } from '../../core/native';
import { askToNotify } from './askToNotify';
import { newTransferId } from './transferId';
import { currentAddress, toPath } from './enqueueUploads';
import { fileNameOf } from './uploadPlan';

/** Saves an entry whose preview copy is on the phone into the downloads folder without the computer; false when there is no such copy. */
export async function saveFromPreviewCache(host: Host, entry: Entry): Promise<boolean> {
  const cached = cachedPreviewUri(host.id, entry);
  if (!cached) return false;
  const id = newTransferId('d');
  const own = new Directory(new Directory(Paths.document, 'downloads'), id);
  own.create({ idempotent: true, intermediates: true });
  const dest = new File(own, fileNameOf(entry.path) || 'file');
  await new File(cached).copy(dest);
  // The file is saved either way; only its row in Transfers can be missing.
  await transfers.recordDone(id, host.id, entry.path, toPath(dest.uri)).catch(ignoreError('transfers: record saved file'));
  return true;
}

/**
 * Queues durable native downloads of [paths] into the app's downloads folder (public Downloads via
 * MediaStore is rfe-bvw.7). Uses the route the client last reached the host on.
 */
export async function enqueueDownloads(host: Host, paths: string[], folder: 'downloads' | 'relay' = 'downloads'): Promise<string[]> {
  // The engine leaves files under "relay" in app storage instead of publishing them (TransferEngine.RELAY_DIR).
  const dir = new Directory(Paths.document, folder);
  dir.create({ idempotent: true, intermediates: true });
  askToNotify();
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
