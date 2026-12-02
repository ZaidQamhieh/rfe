import { ignoreError } from '../../core/log';
import { connectivityIn, reachabilityStore } from '../../core/reachability';
import { hostStore } from '../../services';
import { watchHost } from '../hosts/reachabilityMonitor';

/**
 * Keeps the paired computers in `hostIds` checked (in the foreground only) and calls `onReturn` each time one of them goes
 * from offline to online. A computer that was never seen offline is not reported. Returns the function that stops.
 */
export function watchForReturn(hostIds: readonly string[], onReturn: (hostId: string) => void): () => void {
  let stopped = false;
  const stops: (() => void)[] = [];
  // Listening starts before watching, so the first answer is never missed.
  const unsubscribe = reachabilityStore.subscribe((now, before) => {
    for (const id of hostIds) if (connectivityIn(before, id) === 'offline' && connectivityIn(now, id) === 'online') onReturn(id);
  });
  void hostStore.listHosts().then((hosts) => {
    if (stopped) return;
    for (const host of hosts) if (hostIds.includes(host.id)) stops.push(watchHost(host));
  }, ignoreError('watch computers for return'));
  return () => {
    stopped = true;
    unsubscribe();
    stops.forEach((stop) => stop());
  };
}
