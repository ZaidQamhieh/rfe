import { Directory, Paths } from 'expo-file-system';

import type { Host } from '../../core/models/host';
import { transfers, type TransferRecord } from '../../core/native';
import { clientForHost, hostStore, keyValue } from '../../services';
import { joinRemotePath } from '../explorer/paths';
import { ignoreError } from '../../core/log';
import { enqueueDownloads } from './enqueueDownloads';
import { currentAddress, enqueueUploadTransfer } from './enqueueUploads';
import { newTransferId } from './transferId';
import { parseJobs, type RelayJob } from './relayPlan';
import { fileNameOf } from './uploadPlan';

const KEY = 'relay.jobs';

/** Reads the saved jobs; a saved list that does not parse is logged and read as empty, and the next save replaces it. */
export async function loadRelayJobs(): Promise<RelayJob[]> {
  const raw = await keyValue.get(KEY);
  try {
    return parseJobs(raw);
  } catch (e) {
    ignoreError('relay copy: saved job list is corrupt')(e);
    return [];
  }
}

/**
 * Reads the saved jobs, then the transfer list: a job is saved only once its download is queued, so a list read after the
 * jobs has that download. The list is read only when there are jobs; otherwise it is empty.
 */
export async function readRelayState(): Promise<{ jobs: RelayJob[]; records: TransferRecord[] }> {
  const jobs = await loadRelayJobs();
  if (jobs.length === 0) return { jobs, records: [] };
  return { jobs, records: await transfers.list() };
}
const saveRelayJobs = (jobs: RelayJob[]) => (jobs.length ? keyValue.set(KEY, JSON.stringify(jobs)) : keyValue.remove(KEY));

/** Waits for the change before it, whether that succeeded or failed; never rejects. */
let lastUpdate: Promise<void> = Promise.resolve();

/**
 * Changes the saved job list: reads it fresh, applies [change] and saves, one change at a time. Every writer goes
 * through here, so a slow caller cannot save an old copy of the list over a job another one added meanwhile.
 */
export function updateRelayJobs(change: (jobs: RelayJob[]) => RelayJob[]): Promise<void> {
  const result = lastUpdate.then(async () => saveRelayJobs(change(await loadRelayJobs())));
  lastUpdate = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Copies files from [source] to [dest] through this phone with the engines that already exist: each file is downloaded
 * from the source, and when that finishes (see useRelayCopy) uploaded to [destDir] on the destination. No computer
 * ever holds the other's credentials. Returns how many files were queued.
 */
export async function startRelayCopy(source: Host, paths: string[], dest: Host, destDir: string): Promise<number> {
  const ids = await enqueueDownloads(source, paths, 'relay');
  const added = ids.map((downloadId, i): RelayJob => ({ downloadId, destHostId: dest.id, destDir, name: fileNameOf(paths[i]) || 'file' }));
  await updateRelayJobs((jobs) => [...jobs, ...added]);
  return ids.length;
}

/** A folder to open the destination browser in: the first shared folder, else the first drive, else the filesystem root. */
export async function destinationStart(host: Host): Promise<string> {
  const client = await clientForHost(host);
  const status = await client.status();
  if (status.roots.length > 0) return status.roots[0];
  const drives = await client.drives().catch(() => []);
  return drives[0]?.path ?? '/';
}

/** Deletes the staged file of a relay download that no upload will take, unless a transfer still reads it. */
export function discardRelayStaging(downloadId: string, records: readonly TransferRecord[]): void {
  if (records.some((r) => r.destPath.includes(`/relay/${downloadId}/`))) return;
  try {
    const staged = new Directory(Paths.document, 'relay', downloadId);
    if (staged.exists) staged.delete();
  } catch (e) {
    ignoreError('relay copy: delete staged file')(e);
  }
}

/** Queues the upload for a finished relay download, then lets go of the download record (the upload deletes the file). */
export async function finishRelay(job: RelayJob, localPath: string): Promise<void> {
  const dest = (await hostStore.listHosts()).find((h) => h.id === job.destHostId);
  if (!dest) {
    await transfers.remove(job.downloadId);
    discardRelayStaging(job.downloadId, []);
    return;
  }
  await enqueueUploadTransfer({ id: newTransferId('u'), hostId: dest.id, address: await currentAddress(dest), localPath, remotePath: joinRemotePath(job.destDir, job.name), overwrite: false });
  await transfers.remove(job.downloadId);
}
