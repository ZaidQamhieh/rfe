import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useStore } from 'zustand';

import { ignoreError } from '../../core/log';
import { transfers } from '../../core/native';
import { clientForHost, hostStore } from '../../services';
import { watchForReturn } from './computerReturn';
import { pendingChanges } from './pendingStore';
import { noteUploadState, resumeWaitingUploads } from './waitingUploads';

/** Replays one computer's waiting changes; those of a computer that is no longer paired stay listed until discarded. */
async function replayHost(hostId: string): Promise<void> {
  const host = (await hostStore.listHosts()).find((h) => h.id === hostId);
  if (!host) return;
  await pendingChanges.replay(hostId, () => clientForHost(host));
}

const replayQuietly = (hostId: string) => void replayHost(hostId).catch(ignoreError('replay file changes'));

/**
 * Sends queued file changes and restarts waiting uploads: at app start, on return to the foreground, when a change is
 * queued and when a computer comes back online. Mount once, at the root.
 */
export function usePendingChanges(): void {
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setForeground(s === 'active'));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    void pendingChanges.load().catch(ignoreError('load file changes'));
    let off = () => {};
    let live = true;
    // Listening starts after the start-up pass, so the pause made by the restart is not taken for the owner's.
    void transfers
      .list()
      .then((records) => resumeWaitingUploads(records, (id) => transfers.resume(id)))
      .catch(ignoreError('resume waiting uploads'))
      .finally(() => {
        if (live) off = transfers.subscribe((r) => void noteUploadState(r).catch(ignoreError('waiting uploads')));
      });
    return () => {
      live = false;
      off();
    };
  }, []);
  // One string of the waiting changes, so the effect runs again only when that set changes.
  const waiting = useStore(pendingChanges.store, (s) => JSON.stringify(s.changes.filter((c) => c.error === null).map((c) => [c.hostId, c.id])));
  useEffect(() => {
    const hostIds = [...new Set((JSON.parse(waiting) as [string, string][]).map(([hostId]) => hostId))];
    if (!foreground || hostIds.length === 0) return;
    const stop = watchForReturn(hostIds, replayQuietly);
    hostIds.forEach(replayQuietly);
    return stop;
  }, [waiting, foreground]);
}
