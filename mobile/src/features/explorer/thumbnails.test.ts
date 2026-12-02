import { busyDelayMs, MAX_BUSY_RETRIES, retryWhileBusy } from '../../core/busyRetry';
import { sleep } from '../../core/sleep';
import { hashKey } from '../../core/hash';
import { thumbnailKey, thumbnails } from './thumbnails';

const mockFetchToFile = jest.fn();
const mockListHosts = jest.fn();
const mockClientForHost = jest.fn();
const mockDirList = jest.fn((): unknown[] => []);

jest.mock('expo-file-system', () => ({
  Directory: class {
    create() {}
    list() {
      return mockDirList();
    }
  },
  File: class {
    exists = false;
    uri = 'file:///cache/thumb.jpg';
  },
  Paths: { cache: '/cache' },
}));
jest.mock('../../core/native', () => ({
  fetchCancelNative: jest.fn(),
  fetchToFileNative: (...args: unknown[]) => mockFetchToFile(...args),
}));
jest.mock('../../core/sleep', () => ({ sleep: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../services', () => ({
  hostStore: { listHosts: (...args: unknown[]) => mockListHosts(...args) },
  clientForHost: (...args: unknown[]) => mockClientForHost(...args),
}));

describe('thumbnail helpers', () => {
  it('cache key includes host, path, size and version', () => {
    expect(thumbnailKey('h', '/a.png', 256, 5)).toBe('h@/a.png@256@5');
    expect(thumbnailKey('h', '/a.png', 256, 6)).not.toBe(thumbnailKey('h', '/a.png', 256, 5));
  });
  it('file names are stable, distinct and filesystem-safe', () => {
    expect(hashKey('k')).toBe(hashKey('k'));
    expect(hashKey('k1')).not.toBe(hashKey('k2'));
    expect(hashKey('h@/weird path/../x?.png@256@1')).toMatch(/^[0-9a-f]{64}$/);
  });
  it('hashKey returns the full SHA-256 hex digest of the UTF-8 key', () => {
    expect(hashKey('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hashKey('é')).toBe('4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c');
  });
  it('busy retries honour a bounded Retry-After, else back off linearly', () => {
    expect(busyDelayMs(1, null)).toBe(200);
    expect(busyDelayMs(3, null)).toBe(600);
    expect(busyDelayMs(1, 0)).toBe(1000);
    expect(busyDelayMs(1, 30)).toBe(2000);
  });
  it('retryWhileBusy waits as the host asked, stops at the first non-busy answer or the retry limit, and gives up once aborted', async () => {
    const busy = { status: 429, retryAfter: null };
    const send = jest.fn().mockResolvedValueOnce(busy).mockResolvedValueOnce({ status: 200, retryAfter: null });
    await expect(retryWhileBusy({ aborted: false }, send)).resolves.toEqual({ status: 200, retryAfter: null });
    expect(sleep).toHaveBeenLastCalledWith(200);
    const always = jest.fn().mockResolvedValue(busy);
    await expect(retryWhileBusy({ aborted: false }, always)).resolves.toEqual(busy);
    expect(always).toHaveBeenCalledTimes(MAX_BUSY_RETRIES + 1);
    const never = jest.fn();
    await expect(retryWhileBusy({ aborted: true }, never)).resolves.toBeNull();
    expect(never).not.toHaveBeenCalled();
  });
});

describe('thumbnails after a missing download grant (403)', () => {
  beforeEach(() => {
    mockFetchToFile.mockReset();
    mockListHosts.mockResolvedValue([{ id: 'deny-host' }]);
    mockClientForHost.mockResolvedValue({ thumbnailSpec: (path: string) => ({ url: `https://agent/v1/thumb${path}`, headers: {}, pin: null }) });
  });

  it('one 403 stops further thumbnail requests for that computer, and forgetDenied asks again', async () => {
    mockFetchToFile.mockResolvedValue({ status: 403, headers: {}, bodyText: '', retryAfter: null });

    await expect(thumbnails.request('deny-host', '/a.png', 1, 256).promise).resolves.toBeNull();
    expect(thumbnails.isDenied('deny-host')).toBe(true);
    expect(thumbnails.isDenied('other-host')).toBe(false);
    const callsAfterDenial = mockFetchToFile.mock.calls.length;

    await expect(thumbnails.request('deny-host', '/b.png', 1, 256).promise).resolves.toBeNull();
    expect(mockFetchToFile).toHaveBeenCalledTimes(callsAfterDenial);

    thumbnails.forgetDenied('deny-host');
    expect(thumbnails.isDenied('deny-host')).toBe(false);
  });
});

describe('thumbnails after a server error', () => {
  it('a non-403 failure resolves to null, so the type icon stays, and is logged', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockFetchToFile.mockReset();
    mockFetchToFile.mockResolvedValue({ status: 500, headers: {}, bodyText: '', retryAfter: null });
    mockListHosts.mockResolvedValue([{ id: 'err-host' }]);
    mockClientForHost.mockResolvedValue({ thumbnailSpec: (path: string) => ({ url: `https://agent/v1/thumb${path}`, headers: {}, pin: null }) });
    try {
      await expect(thumbnails.request('err-host', '/d.png', 1, 256).promise).resolves.toBeNull();
      expect(warn.mock.calls.some((c) => String(c[0]).includes('thumbnail'))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('thumbnail cache eviction failure', () => {
  it('is logged as a warning and the thumbnail still resolves', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockDirList.mockImplementation(() => {
      throw new Error('cache listing failed');
    });
    mockListHosts.mockResolvedValue([{ id: 'evict-host' }]);
    mockClientForHost.mockResolvedValue({ thumbnailSpec: (path: string) => ({ url: `https://agent/v1/thumb${path}`, headers: {}, pin: null }) });
    mockFetchToFile.mockReset();
    mockFetchToFile.mockResolvedValue({ status: 200, headers: {}, bodyText: '', retryAfter: null });

    try {
      await expect(thumbnails.request('evict-host', '/c.png', 1, 256).promise).resolves.toBe('file:///cache/thumb.jpg');
      await new Promise((r) => setTimeout(r, 0));
      expect(warn.mock.calls.some((c) => String(c[0]).includes('thumbnail cache eviction'))).toBe(true);
    } finally {
      warn.mockRestore();
      mockDirList.mockImplementation(() => []);
    }
  });
});
