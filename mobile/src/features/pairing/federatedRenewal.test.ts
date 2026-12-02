import { hostFromJson, hostToJson, type Host } from '../../core/models/host';
import {
  keepRenewed,
  RENEW_EVERY_MS,
  renewMember,
  RETRY_MS,
  setRenewalTimers,
  stopAllRenewals,
  syncFederatedRenewals,
  type Timers,
} from './federatedRenewal';

/** Manual timers: the test fires them in order. */
function fakeTimers() {
  const queue: { fn: () => void; ms: number; live: boolean }[] = [];
  const timers: Timers = {
    set(fn, ms) {
      const t = { fn, ms, live: true };
      queue.push(t);
      return t;
    },
    clear(handle) {
      (handle as { live: boolean }).live = false;
    },
  };
  return {
    timers,
    queue,
    /** Runs the next armed timer (if live) and returns its delay. */
    fire(): number | undefined {
      const t = queue.shift();
      if (!t || !t.live) return undefined;
      t.fn();
      return t.ms;
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('keepRenewed', () => {
  afterEach(() => stopAllRenewals());

  it('renews after RENEW_EVERY_MS and again after each success', async () => {
    const f = fakeTimers();
    const renew = jest.fn(async () => true);
    keepRenewed(renew, f.timers);
    expect(f.queue[0].ms).toBe(RENEW_EVERY_MS);
    expect(f.fire()).toBe(RENEW_EVERY_MS);
    await flush();
    expect(renew).toHaveBeenCalledTimes(1);
    expect(f.queue[0].ms).toBe(RENEW_EVERY_MS);
  });

  it('retries a failed renewal after RETRY_MS', async () => {
    const f = fakeTimers();
    keepRenewed(async () => {
      throw new Error('account server unreachable');
    }, f.timers);
    f.fire();
    await flush();
    expect(f.queue[0].ms).toBe(RETRY_MS);
    expect(RETRY_MS).toBeLessThan(RENEW_EVERY_MS);
  });

  it('stops for good once renew resolves to false', async () => {
    const f = fakeTimers();
    const renew = jest.fn(async () => false);
    keepRenewed(renew, f.timers);
    f.fire();
    await flush();
    expect(f.queue).toHaveLength(0);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('stop() cancels the armed timer', () => {
    const f = fakeTimers();
    const stop = keepRenewed(async () => true, f.timers);
    stop();
    expect(f.fire()).toBeUndefined();
  });
});

describe('renewMember', () => {
  it('stops when the host is no longer signed in through an account server', async () => {
    const store = {
      listHosts: async (): Promise<Host[]> => [{ id: 'm', label: 'PC', address: 'm:1' }],
      getPin: async () => 'AA',
    };
    const deps = { pairing: { store }, clientFor: async () => ({}) } as unknown as Parameters<typeof renewMember>[0];
    expect(await renewMember(deps, 'm')).toBe(false);
  });

  it('stops when the account server it names was forgotten', async () => {
    const store = {
      listHosts: async (): Promise<Host[]> => [{ id: 'm', label: 'PC', address: 'm:1', signedInVia: 'gone' }],
      getPin: async () => 'AA',
    };
    const deps = { pairing: { store }, clientFor: async () => ({}) } as unknown as Parameters<typeof renewMember>[0];
    expect(await renewMember(deps, 'm')).toBe(false);
  });

  it('syncFederatedRenewals starts only hosts with a federated sign-in', async () => {
    const f = fakeTimers();
    const store = {
      listHosts: async (): Promise<Host[]> => [
        { id: 'plain', label: 'A', address: 'a:1' },
        { id: 'fed', label: 'B', address: 'b:1', signedInVia: 'acct' },
      ],
      getPin: async () => 'AA',
    };
    const deps = { pairing: { store }, clientFor: async () => ({}) } as unknown as Parameters<typeof syncFederatedRenewals>[0];
    setRenewalTimers(f.timers);
    await syncFederatedRenewals(deps);
    await syncFederatedRenewals(deps); // a second sync does not start a second timer
    expect(f.queue).toHaveLength(1);
  });
});

describe('signedInVia on the host record', () => {
  it('round-trips through the stored JSON', () => {
    const h: Host = { id: 'm', label: 'PC', address: 'm:1', signedInVia: 'acct-1' };
    expect(hostFromJson(hostToJson(h))).toEqual(h);
  });

  it('is absent from the JSON when not set, so older records read unchanged', () => {
    expect(hostToJson({ id: 'm', label: 'PC', address: 'm:1' })).not.toHaveProperty('signedInVia');
  });
});
