import { useEffect, useRef } from 'react';

import { connectAgentEvents } from '../../core/agentEvents';
import { eventStreamNative } from '../../core/native';
import type { Host } from '../../core/models/host';
import { clientForHost } from '../../services';
import { appsEventHandler } from './appsLogic';

/**
 * Keeps the agent's change-hint stream open while the screen is shown and calls `onChange` when the set of running apps
 * changed (or the stream reconnected after a gap). There is no timer: the agent says when something happened.
 */
export function useAppsEvents(host: Host | null | undefined, onChange: () => void, onError: (e: unknown) => void): void {
  const latest = useRef(onChange);
  const latestError = useRef(onError);
  useEffect(() => {
    latest.current = onChange;
    latestError.current = onError;
  });
  useEffect(() => {
    if (!host) return;
    let live = true;
    let stop: (() => void) | null = null;
    clientForHost(host)
      .then((cl) => {
        if (!live) return;
        const handle = appsEventHandler(() => latest.current());
        stop = connectAgentEvents(eventStreamNative, () => cl.eventsSpec(), handle);
      })
      .catch((e: unknown) => {
        // A failed stream setup (for example no pin yet) goes to the screen as its load error.
        latestError.current(e);
      });
    return () => {
      live = false;
      stop?.();
    };
  }, [host]);
}
