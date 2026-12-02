import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useStore } from 'zustand';

import type { Host } from '../../core/models/host';
import { connectivityIn, reachabilityStore } from '../../core/reachability';
import { updateWatchedHost, watchHost } from '../hosts/reachabilityMonitor';

/**
 * True while the chosen computer is answering. It joins the app's shared reachability checks while the screen is
 * focused. False before the first answer, while offline or no longer trusting this phone, and when none is chosen.
 */
export function useComputerReached(host: Host | undefined): boolean {
  const hostRef = useRef(host);
  useLayoutEffect(() => {
    hostRef.current = host;
  }, [host]);
  useEffect(() => {
    if (host) updateWatchedHost(host);
  }, [host]);
  const id = host?.id;
  useFocusEffect(
    useCallback(
      // Keyed on the id, so a fresh record for the same computer does not restart the checks.
      () => (hostRef.current && hostRef.current.id === id ? watchHost(hostRef.current) : undefined),
      [id],
    ),
  );
  return useStore(reachabilityStore, (s) => id !== undefined && connectivityIn(s, id) === 'online');
}
