import { useEffect, useMemo } from 'react';
import { useStore } from 'zustand';

import type { Host } from '../../core/models/host';
import { humanizeError } from '../../core/humanizeError';
import { ignoreError } from '../../core/log';
import { connectAgentEvents } from '../../core/agentEvents';
import { eventStreamNative } from '../../core/native';
import { clientForHost, listingCache } from '../../services';
import { useResolvedView, useResolvedVisibility, useSettings } from '../../state/settings';
import { atRoot, createExplorer, deriveDisplay, needsFullLoad, type Explorer, type ExplorerState } from './explorerStore';
import type { StoreApi } from 'zustand/vanilla';

/** How long after the last change hint the open folder is refetched. */
const EVENT_REFRESH_DEBOUNCE_MS = 400;

type Handle = StoreApi<ExplorerState> & Explorer;
const registry = new Map<string, Handle>();
const registryKey = (hostId: string, rootPath: string) => `${hostId}\u0000${rootPath}`;

/** One explorer per (host, root); kept alive while its screen is mounted and reused on remount so navigation state survives tab switches. */
export function explorerFor(host: Host, rootPath: string): Handle {
  const key = registryKey(host.id, rootPath);
  let h = registry.get(key);
  if (!h) {
    h = createExplorer({ hostId: host.id, rootPath, getClient: () => clientForHost(host), cache: listingCache, humanize: humanizeError });
    registry.set(key, h);
  }
  return h;
}

/**
 * Sends a computer's kept explorers (only the one for [rootPath] when given) back to the top of their shared folder,
 * so that opening a place by name does not land on the folder that was left open earlier.
 */
export function rewindExplorers(hostId: string, rootPath?: string) {
  for (const [key, ex] of registry) {
    const wanted = rootPath === undefined ? key.startsWith(registryKey(hostId, '')) : key === registryKey(hostId, rootPath);
    if (wanted && !atRoot(ex.getState())) ex.navigateTo(0);
  }
}

/** Subscribes a screen to an explorer plus its resolved view/visibility settings and derived display lists. */
export function useExplorer(host: Host, rootPath: string) {
  const ex = useMemo(() => explorerFor(host, rootPath), [host, rootPath]);
  const state = useStore(ex);
  const view = useResolvedView(host.id);
  const vis = useResolvedVisibility(host.id);
  const foldersFirst = useSettings((x) => x.state.app.foldersFirst);
  const derived = useMemo(() => deriveDisplay({ entries: state.entries, showHidden: state.showHidden }, view.sort, vis, foldersFirst), [state.entries, state.showHidden, view.sort, vis, foldersFirst]);
  // The agent says when files changed (an upload finished, another phone renamed something), so the list refetches by itself.
  useEffect(() => {
    let live = true;
    let stop: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    void clientForHost(host)
      .then((cl) => {
        if (!live) return;
        let first = true;
        stop = connectAgentEvents(eventStreamNative, () => cl.eventsSpec(), (kind) => {
          // "hello" opens every connection; only a reconnect (not the first) needs a refresh on top of the initial load.
          // Unless that load failed or only the cache is showing: then the first hello means the agent is reachable now.
          if (kind === 'hello' && first) {
            first = false;
            const s = ex.getState();
            if (!needsFullLoad(s)) return;
          }
          if (kind !== 'files' && kind !== 'hello') return;
          // A burst of changes (a batch upload) is one refetch, shortly after the last hint.
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            const s = ex.getState();
            // A failed or cache-only list needs the full load (spinner, errors); a fresh one is patched quietly.
            void (needsFullLoad(s) ? ex.load() : ex.quietRefresh());
          }, EVENT_REFRESH_DEBOUNCE_MS);
        }, undefined, () => {
          // The agent's certificate no longer matches the pin: reload so the list call surfaces the identity-changed state.
          if (live) void ex.load();
        });
      })
      .catch(ignoreError('agent event stream'));
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      stop?.();
    };
  }, [host, ex]);
  useEffect(() => {
    if (ex.getState().entries.length === 0 && !ex.getState().loading) void ex.load();
  }, [ex]);
  return { ex, state, view, ...derived };
}
