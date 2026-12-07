import { createElement, type ReactElement } from 'react';
import { act, create } from 'react-test-renderer';

import type { Host } from '../../core/models/host';
import { OfflineHostBanner } from '../explorer/OfflineHostBanner';
import { ComputerStateView } from './ComputerStateView';
import { connectHeadline } from './connectLogic';
import { stateLine } from './nameplateLogic';
import { switcherRowState } from './switcherLogic';

const mockShared = { offline: true };
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('./useHostStatus', () => ({
  useHostOffline: () => ({ offline: mockShared.offline, reason: null, status: 'Offline · last seen 5m ago' }),
}));

const now = new Date('2026-12-01T12:00:00Z');
const lastSeen = new Date('2026-12-01T11:55:00Z');
const WORDING = 'Offline · last seen 5m ago';
const wakeable = { id: 'w', label: 'Studio PC', address: '192.168.1.20:8765', macAddress: 'aa:bb:cc:dd:ee:ff' } as Host;
const plain = { id: 'p', label: 'Studio PC', address: '192.168.1.20:8765' } as Host;
const offline = { online: false, checking: false, untrusted: false, refused: false, activeAddress: null, lastSeen };

/** Every piece of text the element renders, one entry per text node. */
async function texts(el: ReactElement): Promise<string[]> {
  let root!: ReturnType<typeof create>;
  await act(async () => {
    root = create(el);
  });
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (typeof n === 'string') out.push(n);
    else if (Array.isArray(n)) n.forEach(walk);
    else if (n && typeof n === 'object') walk((n as { children?: unknown }).children);
  };
  walk(root.toJSON());
  await act(async () => root.unmount());
  return out;
}

beforeAll(() => jest.useFakeTimers({ now }));
afterAll(() => jest.useRealTimers());

describe('one wording for a computer that does not answer', () => {
  it.each([wakeable, plain])('Home and the computer switcher say the same (%#)', (host) => {
    expect(stateLine(offline, now).phrase).toBe(WORDING);
    expect(switcherRowState(offline, host, now).phrase).toBe(WORDING);
    expect(stateLine({ ...offline, lastSeen: null }, now).phrase).toBe('Offline');
  });

  it('the Connection screen says it', () => {
    const head = connectHeadline('offline', 'Studio PC', lastSeen, now);
    expect(head.phrase).toBe(WORDING);
    expect(head.title).toBe('Studio PC is offline');
    expect(connectHeadline('offline', 'Studio PC', null, now).phrase).toBe('Offline');
  });

  it.each(['lost', 'asleep'] as const)('the %s panel (Home and Identity) is headed by it', async (kind) => {
    const all = await texts(createElement(ComputerStateView, { kind, name: 'Studio PC', lastSeen, onRetry: () => {} }));
    expect(all).toContain(WORDING);
    expect(all.join('\n')).toContain('Studio PC');
    expect(all.join('\n')).not.toMatch(/stopped answering|not running|not reachable|connection lost/i);
  });

  it('keeps a changed identity and removed access apart', () => {
    expect(stateLine({ ...offline, untrusted: true }, now).phrase).not.toContain('Offline');
    expect(stateLine({ ...offline, refused: true }, now).phrase).not.toContain('Offline');
  });

  it('the folder banner says it, and gives no last-seen time before a check has found the computer offline', async () => {
    expect(await texts(createElement(OfflineHostBanner, { host: plain }))).toContain(`${WORDING} · showing cached files`);
    mockShared.offline = false;
    expect(await texts(createElement(OfflineHostBanner, { host: plain }))).toContain('Offline · showing cached files');
  });
});
