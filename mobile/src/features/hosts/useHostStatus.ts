import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useStore } from 'zustand';

import type { Host } from '../../core/models/host';
import { connectivityIn, offlineLine, offlineReasonIf, reachabilityStore, snapshotIn, type HostSnapshot } from '../../core/reachability';
import { refreshHost, updateWatchedHost, watchHost } from './reachabilityMonitor';

export type HostStatus = HostSnapshot & {
  online: boolean;
  refresh(): void;
};

/** Keeps [host] checked while the calling screen is focused. */
function useWatchedHost(host: Host, onHostLearned?: () => void) {
  const hostRef = useRef(host);
  const learnedRef = useRef(onHostLearned);
  useLayoutEffect(() => {
    hostRef.current = host;
    learnedRef.current = onHostLearned;
  }, [host, onHostLearned]);
  useEffect(() => updateWatchedHost(host), [host]);
  const { id } = host;
  useFocusEffect(
    useCallback(
      // The id is the identity of the watch; edits to the same host are handed over above without restarting it.
      () => (hostRef.current.id === id ? watchHost(hostRef.current, () => learnedRef.current?.()) : undefined),
      [id],
    ),
  );
}

/**
 * The full live status of one computer, shared by every screen that asks. Re-renders on every check, so a screen that
 * only needs to know whether the computer is offline should use [useHostOffline].
 */
export function useHostStatus(host: Host, onHostLearned?: () => void): HostStatus {
  useWatchedHost(host, onHostLearned);
  const state = useStore(reachabilityStore, (s) => snapshotIn(s, host.id));
  return { ...state, online: state.health !== null, refresh: () => refreshHost(host) };
}

/**
 * Whether [host] is offline, re-rendering only when an answer here changes. `reason` goes next to a disabled action
 * and is null unless offline; `status` is the "Offline · last seen ..." line for banners about cached content.
 */
export function useHostOffline(host: Host): { offline: boolean; reason: string | null; status: string } {
  useWatchedHost(host);
  const offline = useStore(reachabilityStore, (s) => connectivityIn(s, host.id) === 'offline');
  const status = useStore(reachabilityStore, (s) => {
    const { lastSeen, checkedAt } = snapshotIn(s, host.id);
    // Counted to the last check, so the same facts always give the same text.
    return offlineLine(lastSeen, checkedAt ?? undefined);
  });
  return { offline, reason: offlineReasonIf(offline), status };
}
