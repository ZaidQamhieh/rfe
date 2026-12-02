import type { TransferRecord } from '../../core/native';
import { ignoreError } from '../../core/log';
import { serialQueue } from '../../core/serialQueue';
import { keyValue } from '../../services';
import { codeOf } from './transferLogic';

// Uploads queued while their computer was offline. The engine pauses anything unfinished when the app restarts, so
// these ids are remembered until the transfer reaches a state that a restart keeps or the owner chose.
const STORAGE_KEY = 'rfe_waiting_uploads';
const write = serialQueue();

async function read(): Promise<string[]> {
  const raw = await keyValue.get(STORAGE_KEY);
  return raw === null ? [] : (JSON.parse(raw) as string[]);
}

const update = (change: (ids: string[]) => string[]) =>
  write(async () => {
    const ids = await read();
    const next = change(ids);
    if (next.length !== ids.length) await keyValue.set(STORAGE_KEY, JSON.stringify(next));
  });

export const rememberWaitingUpload = (id: string) => update((ids) => [...ids, id]);

/**
 * Forgets an upload once it has ended, been paused while the app ran, started moving bytes, or failed for a reason
 * other than not reaching the computer (that one is retried, and a restart during a retry pauses it).
 */
export async function noteUploadState(r: TransferRecord): Promise<void> {
  if (r.state === 'QUEUED' || (r.state === 'RUNNING' && r.received === 0)) return;
  if (r.state === 'FAILED' && codeOf(r.error ?? '') === 'ERR_CONNECTION') return;
  await update((ids) => ids.filter((id) => id !== r.id));
}

/** At app start: resumes the remembered uploads the restart paused, and forgets the ones the engine no longer has. */
export async function resumeWaitingUploads(records: readonly TransferRecord[], resume: (id: string) => Promise<void>): Promise<void> {
  const ids = await read();
  const live = records.filter((r) => ids.includes(r.id));
  await update((all) => all.filter((id) => !ids.includes(id) || live.some((r) => r.id === id)));
  for (const r of live) {
    if (r.state === 'PAUSED') await resume(r.id).catch(ignoreError('resume a waiting upload'));
    else await noteUploadState(r);
  }
}
