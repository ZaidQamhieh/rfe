import { createStore } from 'zustand/vanilla';

import { t } from '../i18n';
import type { Drive, Health } from './api/models';
import { relativeLabel } from './format';

/** What the app currently knows about one paired computer, shared by every screen. */
export type HostSnapshot = {
  /** No check has finished yet. Later checks leave it false, so the screen does not flicker. */
  checking: boolean;
  /** A check the user asked for is running; the previous answer stays in the other fields until it finishes. */
  rechecking: boolean;
  /** When the last check finished; null until one has. */
  checkedAt: Date | null;
  /** The last health answer; null when the last check got none. */
  health: Health | null;
  /** The computer answered with a different certificate than the one this phone pinned. */
  untrusted: boolean;
  /** The computer answered, but its sign-in check refused this phone's token (it was removed there). */
  refused: boolean;
  activeAddress: string | null;
  /** Time of the last successful contact. */
  lastSeen: Date | null;
  drives: Drive[] | null;
};

export const UNKNOWN_HOST: Readonly<HostSnapshot> = { checking: true, rechecking: false, checkedAt: null, health: null, untrusted: false, refused: false, activeAddress: null, lastSeen: null, drives: null };

/** Snapshots by host id. Filled while a computer is being watched; read or subscribe from anywhere. */
export const reachabilityStore = createStore<Readonly<Record<string, HostSnapshot>>>(() => ({}));

type Snapshots = Readonly<Record<string, HostSnapshot>>;

/** One computer's facts out of a whole store state (a selector or a subscriber's argument); unknown when it has none. */
export const snapshotIn = (all: Snapshots, hostId: string): HostSnapshot => all[hostId] ?? UNKNOWN_HOST;

/** The current facts about one computer, for code outside React. */
export const snapshotOf = (hostId: string): HostSnapshot => snapshotIn(reachabilityStore.getState(), hostId);

/** Merges new facts into one computer's snapshot and tells every subscriber. */
export function patchSnapshot(hostId: string, patch: Partial<HostSnapshot>) {
  reachabilityStore.setState({ [hostId]: { ...snapshotOf(hostId), ...patch } });
}

/** The least time between two storage writes of one computer's last contact. */
const CONTACT_SAVE_INTERVAL_MS = 10_000;

/**
 * Returns the function to call whenever a computer answers. It updates the shared "last seen" at once and passes it to
 * [save] right away, then at most once per interval, finishing with the newest time so none is left unsaved.
 */
export function contactRecorder(save: (hostId: string, at: Date) => void): (hostId: string) => void {
  // One entry per computer inside its quiet interval, holding the newest time not yet saved.
  const unsaved = new Map<string, Date | null>();
  const write = (hostId: string, at: Date) => {
    unsaved.set(hostId, null);
    setTimeout(() => {
      const newer = unsaved.get(hostId);
      unsaved.delete(hostId);
      if (newer) write(hostId, newer);
    }, CONTACT_SAVE_INTERVAL_MS);
    save(hostId, at);
  };
  return (hostId) => {
    const at = new Date();
    patchSnapshot(hostId, { lastSeen: at });
    if (unsaved.has(hostId)) unsaved.set(hostId, at);
    else write(hostId, at);
  };
}

/** One word for a snapshot. "offline" means a finished check got no answer; changed identity and removed access stay separate. */
export type Connectivity = 'unknown' | 'online' | 'offline' | 'untrusted' | 'refused';

export function connectivityOf(s: HostSnapshot): Connectivity {
  if (s.untrusted) return 'untrusted';
  if (s.refused) return 'refused';
  if (s.health) return 'online';
  return s.checkedAt ? 'offline' : 'unknown';
}

/** [connectivityOf] for one computer in a whole store state. */
export const connectivityIn = (all: Snapshots, hostId: string): Connectivity => connectivityOf(snapshotIn(all, hostId));

/** True once a finished check got no answer. Only as fresh as the last time something watched the computer. */
export const isOffline = (hostId: string): boolean => connectivityIn(reachabilityStore.getState(), hostId) === 'offline';

/** The text to show next to an action that is disabled because the computer is offline; null when it is not. */
export const offlineReasonIf = (offline: boolean): string | null => (offline ? t('offlineReason') : null);

export const offlineReason = (hostId: string): string | null => offlineReasonIf(isOffline(hostId));

/** Live [isOffline], for a control outside React state that must gray out while the computer is offline (a toast's Undo). */
export const offlineGate = (hostId: string) => ({ subscribe: (onChange: () => void) => reachabilityStore.subscribe(onChange), get: () => isOffline(hostId) });

/** The one wording for a computer that does not answer: "Offline · last seen 5m ago", or "Offline" if it never answered. */
export function offlineLine(lastSeen: Date | null, now: Date = new Date()): string {
  return lastSeen ? t('statusOfflineLastSeen', { relative: relativeLabel(lastSeen, now) }) : t('offlineStatus');
}
