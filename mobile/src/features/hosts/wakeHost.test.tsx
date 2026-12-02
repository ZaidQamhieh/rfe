import { createElement } from 'react';
import { act, create } from 'react-test-renderer';

import type { Host } from '../../core/models/host';
import { patchSnapshot } from '../../core/reachability';
import { sendWakeOnLan } from '../../core/native';
import { ComputerStateView } from './ComputerStateView';
import { wakeHost } from './useWorkspaces';

jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('expo-router', () => ({ useFocusEffect: () => {} }));
jest.mock('../../core/native', () => ({ widgetSet: jest.fn(async () => {}), sendWakeOnLan: jest.fn(async () => true) }));

const mockPc = { up: false, pings: 0 };
jest.mock('../../services', () => ({
  keyValue: {},
  ensureLegacyImport: async () => {},
  hostStore: { getLastSeen: async () => null, getRefused: async () => false, setRefused: async () => {}, patchHost: async () => false },
  clientForHost: async () => ({
    activeAddress: '192.168.1.20:8765',
    health: async () => {
      mockPc.pings += 1;
      if (!mockPc.up) throw new Error('unreachable');
      return { name: 'pc', readOnly: false };
    },
    drives: async () => [],
  }),
}));

const send = jest.mocked(sendWakeOnLan);
const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn() };
const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms);

let seq = 0;
let host: Host;

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  Object.assign(mockPc, { up: false, pings: 0 });
  host = { id: `wake-${++seq}`, label: 'Studio PC', address: '192.168.1.20:8765', macAddress: 'aa:bb:cc:dd:ee:ff' } as Host;
});
afterEach(async () => {
  await advance(120_000);
  jest.useRealTimers();
});

describe('waking a computer', () => {
  it('says it is waiting, then that the computer came online, and stops checking', async () => {
    const done = wakeHost(host, toast);
    await advance(10_000);
    expect(toast.info).toHaveBeenCalledWith('Wake signal sent. Waiting for Studio PC to come online…');
    expect(toast.success).not.toHaveBeenCalled();
    mockPc.up = true;
    await advance(10_000);
    expect(await done).toBe('up');
    expect(toast.success).toHaveBeenCalledWith('Studio PC is online');
    expect(toast.error).not.toHaveBeenCalled();
    const pings = mockPc.pings;
    await advance(20_000);
    expect(mockPc.pings).toBe(pings);
  });

  it('reports failure when the computer never answers, even if it was online earlier', async () => {
    patchSnapshot(host.id, { checking: false, checkedAt: new Date(Date.now() - 60_000), health: { name: 'pc' } as never });
    const done = wakeHost(host, toast);
    await advance(100_000);
    expect(await done).toBe('timeout');
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Studio PC did not come online.'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('sends one signal however often Wake is tapped while waiting, and can be tried again afterwards', async () => {
    const first = wakeHost(host, toast);
    await advance(5000);
    expect(await wakeHost(host, toast)).toBe('already-waking');
    expect(send).toHaveBeenCalledTimes(1);
    await advance(100_000);
    await first;
    const again = wakeHost(host, toast);
    await advance(100_000);
    await again;
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('reports a signal that could not be sent', async () => {
    send.mockRejectedValueOnce(new Error('network unreachable'));
    expect(await wakeHost(host, toast)).toBe('send-failed');
    expect(toast.error).toHaveBeenCalledWith('Could not send the wake signal from this phone.');
  });

  it('says why a computer with no known network card address cannot be woken', async () => {
    expect(await wakeHost({ ...host, macAddress: undefined }, toast)).toBe('cannot-wake');
    expect(send).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Studio PC cannot be woken'));
  });

  it('shows the Wake button busy while waiting', async () => {
    let root!: ReturnType<typeof create>;
    await act(async () => {
      root = create(createElement(ComputerStateView, { kind: 'asleep', name: 'Studio PC', waking: true, onWake: () => {}, onRetry: () => {} }));
    });
    expect(root.root.findAll((n) => n.props.label === 'Wake it' && n.props.busy === true).length).toBeGreaterThan(0);
    await act(async () => root.unmount());
  });
});
