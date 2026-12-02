import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { UNKNOWN_HOST, patchSnapshot } from '../../core/reachability';
import type { Host } from '../../core/models/host';
import type { Health } from '../../core/api/models';
import { useComputerReached } from './useComputerReached';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockUnwatch = jest.fn();
const mockWatch = jest.fn((_host: unknown) => mockUnwatch);

// Boundaries only: screen focus, and the monitor that does the network checks (the test writes their answers itself).
jest.mock('expo-router', () => ({ useFocusEffect: (fn: () => void) => jest.requireActual('react').useEffect(fn, [fn]) }));
jest.mock('../hosts/reachabilityMonitor', () => ({ watchHost: (h: unknown) => mockWatch(h), updateWatchedHost: () => {} }));

const desk = { id: 'reach-1', label: 'Desk', address: '192.168.1.20:8765' } as Host;
const answer = { health: {} as Health, checkedAt: new Date(0) };

const seen = jest.fn();
function Probe({ host }: { host: Host | undefined }) {
  seen(useComputerReached(host));
  return null;
}
/** What the hook returned on the latest render. */
const reached = (): unknown => seen.mock.calls.at(-1)?.[0];

describe('useComputerReached (rfe-pksk.3)', () => {
  it('is false until the watched computer answers, and again once it stops or refuses this phone', async () => {
    let r: ReactTestRenderer | undefined;
    await act(async () => {
      r = create(createElement(Probe, { host: undefined }));
    });
    expect(reached()).toBe(false);
    expect(mockWatch).not.toHaveBeenCalled();

    await act(async () => r!.update(createElement(Probe, { host: desk })));
    expect(mockWatch).toHaveBeenCalledWith(desk);
    expect(reached()).toBe(false);
    await act(async () => patchSnapshot(desk.id, { ...UNKNOWN_HOST, checking: false, checkedAt: new Date(0) }));
    expect(reached()).toBe(false);
    await act(async () => patchSnapshot(desk.id, answer));
    expect(reached()).toBe(true);
    await act(async () => patchSnapshot(desk.id, { refused: true }));
    expect(reached()).toBe(false);

    // A fresh record for the same computer keeps the running watch.
    await act(async () => r!.update(createElement(Probe, { host: { ...desk, label: 'Study' } })));
    expect(mockWatch).toHaveBeenCalledTimes(1);
    expect(mockUnwatch).not.toHaveBeenCalled();
    await act(async () => r!.unmount());
    expect(mockUnwatch).toHaveBeenCalledTimes(1);
  });
});
