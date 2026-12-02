import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { AppState } from 'react-native';

import type { TransferRecord } from '../../core/native';
import { patchSnapshot, reachabilityStore } from '../../core/reachability';
import { useAutoRetry } from './useAutoRetry';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockResume = jest.fn((_id: string) => Promise.resolve());
const mockList = jest.fn();
let mockEmit: (r: TransferRecord) => void = () => {};
const mockStop = jest.fn();
const mockWatch = jest.fn((_host: { id: string }) => mockStop);

jest.mock('../../core/native', () => ({
  transfers: {
    list: () => mockList(),
    resume: (id: string) => mockResume(id),
    subscribe: (cb: (r: TransferRecord) => void) => {
      mockEmit = cb;
      return () => {};
    },
  },
}));
jest.mock('../../services', () => ({ hostStore: { listHosts: async () => [{ id: 'h1' }, { id: 'h2' }] } }));
// The monitor asks the network; the test publishes its answers into the real shared store instead.
jest.mock('../hosts/reachabilityMonitor', () => ({ watchHost: (h: { id: string }) => mockWatch(h) }));

const failed = (id: string, hostId = 'h1', error = 'ERR_CONNECTION: timeout'): TransferRecord => ({
  id,
  hostId,
  address: 'a',
  remotePath: '/Docs/a.txt',
  destPath: 'content://a',
  state: 'FAILED',
  received: 0,
  total: 100,
  error,
});
const health = { name: 'pc' } as never;
const answer = (id: string, up: boolean) => act(async () => patchSnapshot(id, { checking: false, checkedAt: new Date(), health: up ? health : null }));

function Probe() {
  useAutoRetry();
  return null;
}
let tree: ReactTestRenderer;
const mount = async (records: TransferRecord[]) => {
  mockList.mockResolvedValue(records);
  await act(async () => {
    tree = create(createElement(Probe));
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  reachabilityStore.setState({}, true);
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() } as never);
});
afterEach(async () => {
  await act(async () => tree.unmount());
  jest.useRealTimers();
});

it('resumes a waiting transfer as soon as its computer returns, also after the timed attempts are used up', async () => {
  await mount([failed('w1')]);
  await answer('h1', false);
  // Burn every timed attempt: each resume fails again.
  for (const wait of [10_000, 60_000, 300_000]) {
    await act(async () => jest.advanceTimersByTime(wait + 1_000));
    await act(async () => mockEmit({ ...failed('w1'), state: 'RUNNING', error: null }));
    await act(async () => mockEmit(failed('w1')));
  }
  expect(mockResume).toHaveBeenCalledTimes(3);
  mockResume.mockClear();
  await answer('h1', true);
  expect(mockResume.mock.calls).toEqual([['w1']]);
});

it('watches only computers that have waiting transfers, and stops when none wait', async () => {
  await mount([failed('w2'), failed('x2', 'h2', 'FORBIDDEN: no')]);
  expect(mockWatch.mock.calls.map(([h]) => h.id)).toEqual(['h1']);
  await act(async () => mockEmit({ ...failed('w2'), state: 'DONE', error: null }));
  expect(mockStop).toHaveBeenCalledTimes(1);
});

it('leaves other failures and other computers alone when a computer returns', async () => {
  await mount([failed('w3'), failed('c3', 'h1', 'CONFLICT: exists'), failed('o3', 'h2')]);
  await answer('h1', false);
  await answer('h2', false);
  await answer('h1', true);
  expect(mockResume.mock.calls).toEqual([['w3']]);
});

it('does not resume at once for a computer that was never seen offline', async () => {
  await mount([failed('w4')]);
  await answer('h1', true);
  await answer('h1', true);
  expect(mockResume).not.toHaveBeenCalled();
});
