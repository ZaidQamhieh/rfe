import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

import { humanizeError } from '../../core/humanizeError';
import { ignoreError } from '../../core/log';
import type { Host } from '../../core/models/host';
import { sendWakeOnLan } from '../../core/native';
import { snapshotOf } from '../../core/reachability';
import { sleep } from '../../core/sleep';
import type { useToast } from '../../design/components';
import { t } from '../../i18n';
import { ensureLegacyImport, hostStore, keyValue } from '../../services';
import { useActiveHost } from '../../state/activeHost';
import { pickHomeHost, readLastHostId, writeLastHostId } from './activeSelection';
import { watchHost } from './reachabilityMonitor';
import { wakeThenOpen, type WakeResult } from './wakeThenOpen';

/** Makes [host] the computer Home, Files, Apps and Activity work on, and remembers it for the next launch. */
export function activateHost(host: Host) {
  useActiveHost.getState().setActive({ host, health: null });
  void writeLastHostId(keyValue, host.id);
}

/** Sends a Wake-on-LAN packet to [mac] and resolves whether it went out; a failure is logged and resolves false. */
function sendWake(mac: string): Promise<boolean> {
  return sendWakeOnLan(mac).catch((e: unknown) => {
    ignoreError('wake on LAN')(e);
    return false;
  });
}

/** How long a wake waits for the computer to answer, and how often it looks for that answer. */
const WAKE_TIMEOUT_MS = 90_000;
const WAKE_POLL_MS = 3_000;

/** Ids of the computers a wake is waiting for, shared so every screen can show it. */
const wakingHosts = createStore<Readonly<Record<string, boolean>>>(() => ({}));

/** True while a wake sent to this computer is still waiting for it to answer. */
export const useWaking = (hostId: string): boolean => useStore(wakingHosts, (s) => s[hostId] === true);

/**
 * Sends a Wake-on-LAN packet to [host], watches the computer until it answers or the wait runs out, and tells the user
 * what happened. A tap while that computer is already being waited for sends nothing more.
 */
export async function wakeHost(host: Host, toast: ReturnType<typeof useToast>): Promise<WakeResult | 'already-waking'> {
  const hostname = host.label;
  const sayWaiting = () => toast.info(t('wakingHost', { hostname }));
  if (wakingHosts.getState()[host.id]) {
    sayWaiting();
    return 'already-waking';
  }
  wakingHosts.setState({ [host.id]: true });
  const startedAt = Date.now();
  const stopWatching = watchHost(host);
  try {
    const result = await wakeThenOpen({
      mac: host.macAddress,
      wake: sendWake,
      // Only a check finished since the tap counts: an older "online" may describe a computer that has since slept.
      isUp: async () => {
        const { health, checkedAt } = snapshotOf(host.id);
        return health !== null && checkedAt !== null && checkedAt.getTime() >= startedAt;
      },
      sleep,
      now: Date.now,
      timeoutMs: WAKE_TIMEOUT_MS,
      intervalMs: WAKE_POLL_MS,
      isCancelled: () => false,
      onWaking: sayWaiting,
    });
    if (result === 'up') toast.success(t('wakeOnline', { hostname }));
    else if (result === 'timeout') toast.error(t('switcherWakeTimedOut', { hostname }));
    else if (result === 'send-failed') toast.error(t('wolPacketFailed'));
    else if (result === 'cannot-wake') toast.error(t('wakeNotPossible', { hostname }));
    return result;
  } finally {
    stopWatching();
    wakingHosts.setState({ [host.id]: false });
  }
}

/** Every paired host (reloaded whenever the screen gains focus) and which one is selected. `hosts` is null until first read. */
export function useWorkspaces() {
  const [hosts, setHosts] = useState<Host[] | null>(null);
  const [lastId, setLastId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeId = useActiveHost((s) => s.active?.host.id ?? null);

  const reload = useCallback(async () => {
    try {
      await ensureLegacyImport();
      const [list, last] = await Promise.all([hostStore.listHosts(), readLastHostId(keyValue)]);
      setHosts(list);
      setLastId(last);
      setError(null);
    } catch (e) {
      setError(humanizeError(e));
    }
  }, []);
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  const selected = hosts ? pickHomeHost(hosts, activeId, lastId) : null;
  return { hosts, selected, error, reload };
}
