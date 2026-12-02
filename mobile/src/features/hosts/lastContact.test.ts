import { snapshotOf } from '../../core/reachability';
import type { Host } from '../../core/models/host';
import { clientForHost, hostStore } from '../../services';

const mockKv = new Map<string, string>();
const mockWrites: [string, string][] = [];
jest.mock('expo-sqlite', () => ({
  openDatabaseSync: () => ({
    execSync: () => {},
    getFirstSync: (_sql: string, key: string) => (mockKv.has(key) ? { v: mockKv.get(key) } : null),
    getAllSync: () => [],
    runSync: (sql: string, key: string, value: string) => {
      if (sql.startsWith('DELETE')) mockKv.delete(key);
      else {
        mockKv.set(key, value);
        mockWrites.push([key, value]);
      }
    },
  }),
}));
jest.mock('expo-file-system', () => ({ Directory: class {}, Paths: { cache: '' } }));
jest.mock('../../../modules/rfe-transport/src/RfeTransportModule', () => ({}));

// The computer: the status it answers with, or null while nothing can reach it.
const mockPc = { status: 200 as number | null };
const mockSecrets = new Map<string, string>();
jest.mock('../../core/native', () => ({
  nativeTransport: {
    request: async () => {
      if (mockPc.status === null) throw Object.assign(new Error('unreachable'), { code: 'ERR_CONNECTION' });
      return { status: mockPc.status, headers: {}, bodyText: '[]' };
    },
  },
  nativeSecureStore: {
    read: async (k: string) => mockSecrets.get(k) ?? null,
    write: async (k: string, v: string) => void mockSecrets.set(k, v),
    delete: async (k: string) => void mockSecrets.delete(k),
  },
  offlineBodies: {},
  transfers: {},
}));

const start = new Date('2026-12-01T19:15:00Z').getTime();
let seq = 0;

/** A computer saved on this phone with a token and a pinned certificate. */
async function paired(): Promise<Host> {
  const host = { id: `contact-${++seq}`, label: 'Studio PC', address: '192.168.1.20:8765' } as Host;
  await hostStore.commitPairing(host, { token: 'test-token', fingerprint: 'ab'.repeat(32) });
  return host;
}
const savedWrites = (id: string) => mockWrites.filter(([k]) => k === `rfe_last_seen_${id}`).map(([, v]) => Number(v));

beforeEach(() => {
  jest.useFakeTimers({ now: start });
  mockPc.status = 200;
});
afterEach(async () => {
  await jest.advanceTimersByTimeAsync(60_000);
  jest.useRealTimers();
});

describe('last successful contact', () => {
  it('is recorded by any successful request of a paired computer, not only by the status check', async () => {
    const host = await paired();
    await (await clientForHost(host)).drives();
    await jest.advanceTimersByTimeAsync(0);
    expect(snapshotOf(host.id).lastSeen).toEqual(new Date(start));
    expect(await hostStore.getLastSeen(host.id)).toEqual(new Date(start));
  });

  it('does not move when the request is refused or gets no answer', async () => {
    const host = await paired();
    const client = await clientForHost(host);
    await client.drives();
    for (const status of [401, 503, null]) {
      await jest.advanceTimersByTimeAsync(20_000);
      mockPc.status = status;
      await expect(client.drives()).rejects.toThrow();
    }
    expect(snapshotOf(host.id).lastSeen).toEqual(new Date(start));
    expect(savedWrites(host.id)).toEqual([start]);
  });

  it('writes storage sparingly during a burst, and still saves the newest contact', async () => {
    const host = await paired();
    const client = await clientForHost(host);
    for (let i = 0; i < 20; i++) {
      await client.drives();
      await jest.advanceTimersByTimeAsync(100);
    }
    expect(snapshotOf(host.id).lastSeen).toEqual(new Date(start + 1900));
    expect(savedWrites(host.id)).toEqual([start]);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(savedWrites(host.id)).toEqual([start, start + 1900]);
  });
});
