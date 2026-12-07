import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { create } from 'zustand';

import type { FileCapability } from '../../core/api/models';
import { ignoreError } from '../../core/log';
import type { Host } from '../../core/models/host';
import { clientForHost } from '../../services';

type Caps = Record<FileCapability, boolean> | undefined;

// The last answer per host, so sheets opened later render the right actions at once. A failed or
// older-agent answer is `undefined`: nothing is hidden and the agent still refuses what is not allowed.
const cache = new Map<string, Caps>();

// Bumped by refreshFileCapabilities; every mounted hook re-reads its host when it changes.
const useCapabilityRefresh = create<{ tick: number }>(() => ({ tick: 0 }));

/** Asks every open screen to read its grants again: the PC owner may have changed them since they were first read. */
export function refreshFileCapabilities(): void {
  useCapabilityRefresh.setState((s) => ({ tick: s.tick + 1 }));
}

/** What this device may do with files on [host] (undefined until known). Read again on a refresh and when the app returns to the foreground. */
export function useFileCapabilities(host: Host): Caps {
  const [caps, setCaps] = useState<Caps>(() => cache.get(host.id));
  useEffect(() => {
    let live = true;
    const read = () => {
      void clientForHost(host)
        .then((c) => c.status())
        .then((s) => {
          // Read-only overrides the grants: the agent refuses every write whatever they say.
          const next = s.readOnly ? { browse: true, download: true, share: true, ...s.fileCapabilities, upload: false, modify: false, delete: false } : s.fileCapabilities;
          cache.set(host.id, next);
          if (live) setCaps(next);
        })
        .catch(ignoreError('file capabilities'));
    };
    read();
    const unsubscribeRefresh = useCapabilityRefresh.subscribe(read);
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') read();
    });
    return () => {
      live = false;
      unsubscribeRefresh();
      sub.remove();
    };
  }, [host]);
  return caps;
}
