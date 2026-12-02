import { createElement } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import type { Host } from '../../core/models/host';
import { isOffline, offlineReason, snapshotOf } from '../../core/reachability';
import { ComputerStateView } from './ComputerStateView';
import { refreshHost } from './reachabilityMonitor';
import { homeStateView } from './switcherLogic';
import { useHostOffline, useHostStatus, type HostStatus } from './useHostStatus';

jest.mock('expo-router', () => ({ useFocusEffect: (fn: () => void) => jest.requireActual('react').useEffect(fn, [fn]) }));
jest.mock('../../core/native', () => ({ widgetSet: jest.fn(async () => {}) }));
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));

// A fake computer: while down, a request fails only after the client's whole timeout (like a powered-off PC).
const pc = { up: true, running: 0, maxRunning: 0, pings: 0, drives: 0 };
jest.mock('../../services', () => ({
  hostStore: {
    getLastSeen: async () => null,
    getRefused: async () => false,
    setRefused: async () => {},
    patchHost: async () => false,
  },
  clientForHost: async (_h: unknown, _probe: boolean, timeoutMs = 15_000) => ({
    activeAddress: '192.168.1.20:8765',
    health: () => {
      pc.pings += 1;
      pc.running += 1;
      pc.maxRunning = Math.max(pc.maxRunning, pc.running);
      return new Promise((resolve, reject) => {
        const answers = pc.up;
        setTimeout(() => {
          pc.running -= 1;
          if (answers) resolve({ name: 'pc', readOnly: false });
          else reject(new Error('timed out'));
        }, answers ? 50 : timeoutMs);
      });
    },
    drives: async () => {
      pc.drives += 1;
      return [];
    },
  }),
}));

let appListeners: ((s: AppStateStatus) => void)[] = [];
const setAppState = (s: AppStateStatus) => {
  (AppState as { currentState: AppStateStatus }).currentState = s;
  appListeners.forEach((l) => l(s));
};
const advance = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

let seq = 0;
let host: Host;
let mounted: ReactTestRenderer[] = [];

/** Mounts one subscriber and returns a reader of its latest value, plus every value it ever rendered. */
async function subscribe<T>(use: () => T) {
  const seen: T[] = [];
  function Probe() {
    seen.push(use());
    return null;
  }
  await act(async () => {
    mounted.push(create(createElement(Probe)));
  });
  return { now: () => seen[seen.length - 1], seen };
}

beforeEach(() => {
  jest.useFakeTimers();
  Object.assign(pc, { up: true, running: 0, maxRunning: 0, pings: 0, drives: 0 });
  appListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, l) => {
    appListeners.push(l as (s: AppStateStatus) => void);
    return { remove: () => void (appListeners = appListeners.filter((x) => x !== l)) };
  });
  setAppState('active');
  host = { id: `reach-${++seq}`, label: 'Studio PC', address: '192.168.1.20:8765' } as Host;
});

afterEach(async () => {
  await act(async () => mounted.forEach((r) => r.unmount()));
  mounted = [];
  await advance(20_000);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('how fast a stopped computer shows offline', () => {
  // The worst moment to stop is right after an answer; the other offsets cover the rest of the check cycle.
  it.each([0, 60, 1000, 2500, 3400, 3600, 5000])('is offline within 7000 ms when it stops %i ms in', async (offset) => {
    const s = await subscribe<HostStatus>(() => useHostStatus(host));
    await advance(100 + offset);
    expect(s.now().online).toBe(true);
    pc.up = false;
    await advance(7000);
    expect(s.now().online).toBe(false);
    expect(s.now().checking).toBe(false);
  });

  it('never runs two checks at once, and does not flash "checking" between them', async () => {
    const s = await subscribe<HostStatus>(() => useHostStatus(host));
    await advance(100);
    const first = s.seen.length;
    await advance(20_000);
    pc.up = false;
    await advance(20_000);
    expect(pc.pings).toBeGreaterThan(8);
    expect(pc.maxRunning).toBe(1);
    expect(s.seen.slice(first).some((v) => v.checking)).toBe(false);
  });

  it('reads the drive list about every 30 s, not on every check', async () => {
    await subscribe<HostStatus>(() => useHostStatus(host));
    await advance(61_000);
    expect(pc.drives).toBe(2);
  });

  it('checks nothing in the background and checks at once on return', async () => {
    const s = await subscribe<HostStatus>(() => useHostStatus(host));
    await advance(100);
    await act(async () => setAppState('background'));
    const before = pc.pings;
    await advance(60_000);
    expect(pc.pings).toBe(before);
    pc.up = false;
    await act(async () => setAppState('active'));
    await advance(3100);
    expect(s.now().online).toBe(false);
  });

  it('stops checking when nobody is watching', async () => {
    await subscribe<HostStatus>(() => useHostStatus(host));
    await advance(100);
    await act(async () => mounted.pop()!.unmount());
    const before = pc.pings;
    await advance(30_000);
    expect(pc.pings).toBe(before);
  });

  it('tells every screen when the computer goes and comes back, with the last contact time', async () => {
    const folder = await subscribe(() => useHostOffline(host));
    const home = await subscribe<HostStatus>(() => useHostStatus(host));
    await advance(100);
    expect(folder.now()).toMatchObject({ offline: false, reason: null });
    const lastContact = home.now().lastSeen!;
    pc.up = false;
    await advance(20_000);
    expect(folder.now()).toMatchObject({ offline: true, reason: 'Computer offline', status: expect.stringMatching(/^Offline · last seen \d+s ago$/) });
    expect([isOffline(host.id), offlineReason(host.id)]).toEqual([true, 'Computer offline']);
    expect(home.now().lastSeen).toEqual(lastContact);
    pc.up = true;
    await advance(7000);
    expect(folder.now()).toMatchObject({ offline: false, reason: null });
    expect(home.now().online).toBe(true);
    expect([isOffline(host.id), offlineReason(host.id)]).toEqual([false, null]);
  });
});

describe('a check the user asks for while the computer is offline', () => {
  it('keeps the offline panel in place and shows busy until a fresh check answers', async () => {
    pc.up = false;
    const s = await subscribe<HostStatus>(() => useHostStatus(host));
    await advance(5000);
    expect(homeStateView(s.now(), host)).toBe('lost');
    const first = s.seen.length;
    for (let tap = 0; tap < 3; tap++) {
      await act(async () => s.now().refresh());
      expect(homeStateView(s.now(), host)).toBe('lost');
      expect(s.now().rechecking).toBe(true);
      await advance(200);
    }
    await advance(10_000);
    expect(s.seen.slice(first).every((v) => homeStateView(v, host) === 'lost')).toBe(true);
    expect(s.now().rechecking).toBe(false);
  });

  it('stays busy while a check that was already running is followed by the requested one', async () => {
    pc.up = false;
    const s = await subscribe<HostStatus>(() => useHostStatus(host));
    // The routine check started at 3500 ms is still running.
    await advance(4000);
    await act(async () => s.now().refresh());
    // It times out at 6500 ms; the requested check starts then.
    await advance(2600);
    expect(s.now().rechecking).toBe(true);
    await advance(3100);
    expect(s.now().rechecking).toBe(false);
  });

  it('is not left busy when the screen closes before the requested check can run', async () => {
    pc.up = false;
    await subscribe(() => useHostStatus(host));
    // The routine check started at 3500 ms is still running, so the requested one is queued behind it.
    await advance(4000);
    await act(async () => refreshHost(host));
    await act(async () => mounted.splice(0).forEach((r) => r.unmount()));
    await advance(10_000);
    expect(snapshotOf(host.id).rechecking).toBe(false);
  });

  it.each([
    ['asleep', 'Try again'],
    ['lost', 'Try now'],
    ['refused', 'Try now'],
  ] as const)('the %s panel shows its retry button busy during the check', async (kind, label) => {
    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(createElement(ComputerStateView, { kind, name: 'Studio PC', retrying: true, onRetry: () => {} }));
    });
    mounted.push(root);
    expect(root.root.findAll((n) => n.props.label === label && n.props.busy === true).length).toBeGreaterThan(0);
  });
});
