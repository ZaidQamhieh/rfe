import { createStore } from 'zustand/vanilla';

import { AgentApiError, ERR_PATH_NOT_FOUND, type AgentClient } from '../../core/api/agentClient';
import type { Entry } from '../../core/api/models';
import { humanizeError } from '../../core/humanizeError';
import { ignoreError } from '../../core/log';
import { serialQueue } from '../../core/serialQueue';
import type { KeyValueStore } from '../../core/storage/hostStore';
import { t } from '../../i18n';

/** What the chosen item looked like, so a later rename or delete cannot hit a different one. */
export type Seen = { isDir: boolean; size?: number; modified?: string };

export type ChangeSpec =
  | { kind: 'newFolder' | 'newFile'; path: string }
  | { kind: 'rename'; path: string; to: string; seen: Seen }
  | { kind: 'delete'; path: string; permanent: boolean; seen: Seen }
  | { kind: 'save'; path: string; text: string; baseModified?: string; overwrite: boolean };

/** One queued file change. `error` is null while it waits for its computer, else why the computer did not do it. */
export type PendingChange = ChangeSpec & { id: string; hostId: string; queuedAt: number; error: string | null; stale?: boolean };

type ReplayClient = Pick<AgentClient, 'createFolder' | 'createFile' | 'rename' | 'delete' | 'meta' | 'putContent'>;

const STORAGE_KEY = 'rfe_pending_changes';

export const seenOf = (e: Entry): Seen => ({ isDir: e.isDir, size: e.size, modified: e.modified });

/** True when a call failed because the computer could not be reached. */
export const isConnectionFailure = (e: unknown): boolean => e instanceof AgentApiError && e.code === 'CONNECTION';

/** A reason, found by the replay itself or by the agent, why a change was not made. */
class Refused extends Error {
  constructor(
    message: string,
    readonly stale = false,
  ) {
    super(message);
  }
}

/** The words shown beside a change the computer did not make. */
function refusalOf(e: unknown): Refused {
  if (e instanceof Refused) return e;
  const code = e instanceof AgentApiError ? e.code : '';
  if (code === 'CONFLICT') return new Refused(t('pcNameExists'));
  if (code === ERR_PATH_NOT_FOUND) return new Refused(t('pcGone'));
  if (code === 'STALE_WRITE') return new Refused(t('pcFileChanged'), true);
  return new Refused(humanizeError(e));
}

/** Throws unless the item at `path` is still the one that was chosen (same kind, size and modified time). */
async function assertUnchanged(client: ReplayClient, path: string, seen: Seen): Promise<void> {
  const now = await client.meta(path);
  const sizeDiffers = !seen.isDir && now.size !== seen.size;
  if (now.isDir !== seen.isDir || sizeDiffers || now.modified !== seen.modified) throw new Refused(t('pcChanged'));
}

/** Makes one change on the computer; resolves the file's new modified time after a save. */
async function apply(client: ReplayClient, c: PendingChange): Promise<string | undefined> {
  switch (c.kind) {
    case 'newFolder':
      await client.createFolder(c.path);
      return undefined;
    case 'newFile':
      await client.createFile(c.path);
      return undefined;
    case 'rename':
      await assertUnchanged(client, c.path, c.seen);
      await client.rename(c.path, c.to);
      return undefined;
    case 'delete': {
      await assertUnchanged(client, c.path, c.seen);
      const [failed] = (await client.delete([c.path], { permanent: c.permanent })).failed;
      if (failed) throw new Refused(failed.errorMessage ?? failed.errorCode ?? t('batchItemFailed'));
      return undefined;
    }
    case 'save':
      // Without the version it was based on, a save could replace newer work: it waits for the owner's word.
      if (!c.overwrite && c.baseModified === undefined) throw new Refused(t('pcFileChanged'), true);
      // The agent compares the version itself; this only stops a deleted file from being written anew.
      if (!c.overwrite) await client.meta(c.path);
      return (await client.putContent(c.path, c.text, c.overwrite ? undefined : c.baseModified)).modified;
  }
}

/**
 * The persisted list of file changes made while a computer could not be reached. They are replayed per computer in the
 * order made; one the computer refuses stays listed with its reason until the owner retries or discards it.
 */
export class PendingChanges {
  readonly store = createStore<{ changes: PendingChange[] }>(() => ({ changes: [] }));
  private loading: Promise<void> | null = null;
  private readonly write = serialQueue();
  private readonly replays = new Map<string, ReturnType<typeof serialQueue>>();
  private lastId = 0;

  constructor(private readonly kv: KeyValueStore) {}

  list = (): PendingChange[] => this.store.getState().changes;

  /** Reads the saved list once; a failed read is tried again by the next call. */
  load(): Promise<void> {
    this.loading ??= (async () => {
      const raw = await this.kv.get(STORAGE_KEY);
      if (raw === null) return;
      try {
        const saved = JSON.parse(raw) as unknown;
        if (!Array.isArray(saved)) throw new Error('not a list');
        this.store.setState({ changes: saved as PendingChange[] });
      } catch (e) {
        // Kept aside rather than overwritten: it may hold typed text.
        await this.kv.set(`${STORAGE_KEY}_unreadable`, raw);
        ignoreError('pending changes: unreadable list')(e);
      }
    })().catch((e) => {
      this.loading = null;
      throw e;
    });
    return this.loading;
  }

  /** Changes the list one writer at a time, saving it before anyone sees it. */
  private mutate(change: (list: PendingChange[]) => PendingChange[]): Promise<void> {
    return this.write(async () => {
      await this.load();
      const next = change(this.list());
      await this.kv.set(STORAGE_KEY, JSON.stringify(next));
      this.store.setState({ changes: next });
    });
  }

  /** Queues changes. A newer save of a file replaces the text of its waiting one and keeps the version that one was based on. */
  add(hostId: string, specs: readonly ChangeSpec[]): Promise<void> {
    return this.mutate((list) =>
      specs.reduce((all, spec) => {
        const older = spec.kind === 'save' ? all.find((c) => c.kind === 'save' && c.hostId === hostId && c.path === spec.path) : undefined;
        if (older && older.kind === 'save' && spec.kind === 'save') {
          const merged: PendingChange = { ...older, text: spec.text, overwrite: spec.overwrite, error: null, stale: false };
          return all.map((c) => (c === older ? merged : c));
        }
        const queuedAt = Date.now();
        const id = `c${queuedAt.toString(36)}-${++this.lastId}`;
        return [...all, { ...spec, id, hostId, queuedAt, error: null }];
      }, list),
    );
  }

  remove(id: string): Promise<void> {
    return this.mutate((list) => list.filter((c) => c.id !== id));
  }

  /** Forgets the waiting save of a file, once a newer one reached the computer. */
  removeSave(hostId: string, path: string): Promise<void> {
    return this.mutate((list) => list.filter((c) => !(c.kind === 'save' && c.hostId === hostId && c.path === path)));
  }

  /** Puts a refused change back in line; `overwrite` is the owner's choice to replace a file that changed. */
  retry(id: string, o: { overwrite?: boolean } = {}): Promise<void> {
    return this.mutate((list) => list.map((c) => (c.id !== id ? c : { ...c, error: null, stale: false, ...(o.overwrite && c.kind === 'save' ? { overwrite: true } : {}) })));
  }

  /** Makes the waiting changes of one computer, oldest first, stopping as soon as it cannot be reached. One run at a time. */
  replay(hostId: string, getClient: () => Promise<ReplayClient>): Promise<void> {
    let run = this.replays.get(hostId);
    if (!run) this.replays.set(hostId, (run = serialQueue()));
    return run(async () => {
      await this.load();
      for (;;) {
        const next = this.list().find((c) => c.hostId === hostId && c.error === null);
        if (!next) return;
        let modified: string | undefined;
        try {
          modified = await apply(await getClient(), next);
        } catch (e) {
          if (isConnectionFailure(e)) return;
          const { message, stale } = refusalOf(e);
          // A text typed while this one was being sent is still waiting and gets its own try.
          await this.mutate((list) => list.map((c) => (c === next ? { ...c, error: message, stale } : c)));
          continue;
        }
        await this.mutate((list) =>
          list.flatMap((c) => {
            if (c.id !== next.id) return [c];
            if (c.kind === 'save' && next.kind === 'save' && c.text !== next.text) return [{ ...c, baseModified: modified, overwrite: false }];
            return [];
          }),
        );
      }
    });
  }
}

/**
 * For a change that just failed: when the failure was the connection, queues it and resolves true. Resolves false for any
 * other failure, and when it could not be saved, so the caller reports the original error.
 */
export async function queueWhenOffline(queue: PendingChanges, hostId: string, error: unknown, specs: readonly ChangeSpec[]): Promise<boolean> {
  if (!isConnectionFailure(error) || specs.length === 0) return false;
  try {
    await queue.add(hostId, specs);
    return true;
  } catch (e) {
    ignoreError('queue a file change')(e);
    return false;
  }
}
