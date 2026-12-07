import { AgentClient, type Transport } from '../../core/api/agentClient';
import type { Entry } from '../../core/api/models';
import { humanizeError } from '../../core/humanizeError';
import type { Host } from '../../core/models/host';
import { patchSnapshot } from '../../core/reachability';
import { shareEntry } from './externalFiles';
import { fetchPreviewFile } from './previewFile';

const mockUnreachable = () => Promise.reject(Object.assign(new Error('failed to connect'), { code: 'ERR_CONNECTION' }));
jest.mock('expo-file-system', () => ({
  Directory: class {
    exists = true;
    create() {}
    list() {
      return [];
    }
  },
  File: class {
    exists = false;
    uri = 'file:///cache/preview';
  },
  Paths: { cache: 'file:///cache' },
}));
jest.mock('../../core/native', () => ({ fetchCancelNative: jest.fn(), fetchToFileNative: jest.fn(() => mockUnreachable()) }));
jest.mock('../offline/offlineDeps', () => ({ offlineDeps: {} }));
jest.mock('../offline/offlineBodies', () => ({ keepOfflineCopy: jest.fn(), restoreOfflineCopy: jest.fn(async () => false) }));
jest.mock('../../services', () => ({ clientForHost: async () => ({ downloadSpec: () => ({ url: 'https://pc/file', headers: {}, pin: 'p' }) }) }));

const PIN = 'ab'.repeat(32);
const transport: Transport = { request: mockUnreachable } as unknown as Transport;
const host = (id: string) => ({ id, label: 'Studio PC', address: '192.168.1.2:8765' }) as Host;
const caught = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected a failure');
    },
    (e: unknown) => e,
  );
const paired = (h: Host) => new AgentClient(h, { transport, deviceToken: 'tok', pinnedFingerprint: PIN });

beforeAll(() => jest.useFakeTimers({ now: new Date('2026-12-01T12:00:00Z') }));
afterAll(() => jest.useRealTimers());

describe('an unreachable computer in error views and toasts', () => {
  it('is a short line with the last contact for a paired computer', async () => {
    const h = host('seen');
    patchSnapshot(h.id, { lastSeen: new Date('2026-12-01T11:55:00Z') });
    expect(humanizeError(await caught(paired(h).status()))).toBe('Offline · last seen 5m ago');
  });

  it('gives no time for a paired computer with no known contact', async () => {
    expect(humanizeError(await caught(paired(host('never')).status()))).toBe('Offline');
  });

  it('is the same short line when opening a file fails in the native download', async () => {
    const h = host('preview');
    patchSnapshot(h.id, { lastSeen: new Date('2026-12-01T11:55:00Z') });
    expect(humanizeError(await caught(fetchPreviewFile(h, { name: 'a.txt', path: '/a.txt', size: 3 } as Entry, 100)))).toBe('Offline · last seen 5m ago');
  });

  it('is the same short line when sharing a file to another app fails', async () => {
    const h = host('share');
    patchSnapshot(h.id, { lastSeen: new Date('2026-12-01T11:55:00Z') });
    expect(humanizeError(await caught(shareEntry(h, { name: 'a.txt', path: '/a.txt', size: 3 } as Entry)))).toBe('Offline · last seen 5m ago');
  });

  it('keeps the address advice while pairing', async () => {
    const pairing = new AgentClient(host('pairing_probe'), { transport, pinnedFingerprint: PIN });
    expect(humanizeError(await caught(pairing.health()))).toContain('Can’t reach it');
    expect(humanizeError(await caught(mockUnreachable()))).toContain('Can’t reach it');
  });
});
