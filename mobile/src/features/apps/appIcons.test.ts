import { fetchToFileNative } from '../../core/native';
import { appIcons, classifyIcon } from './appIcons';

const mockFiles = new Map<string, Uint8Array>();
jest.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    constructor(base: unknown, ...parts: string[]) {
      const head = typeof base === 'string' ? `file://${base}` : (base as Directory).uri;
      this.uri = [head, ...parts].join('/');
    }
    create() {}
  }
  class File {
    uri: string;
    constructor(dir: Directory | string, name?: string) {
      this.uri = typeof dir === 'string' ? dir : `${dir.uri}/${name}`;
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    get modificationTime() {
      return Date.now();
    }
    async bytes() {
      return mockFiles.get(this.uri)!;
    }
    write(bytes: Uint8Array) {
      mockFiles.set(this.uri, bytes);
    }
    delete() {
      mockFiles.delete(this.uri);
    }
  }
  return { File, Directory, Paths: { cache: '/cache' } };
});
jest.mock('../../core/native', () => ({ fetchToFileNative: jest.fn(), fetchCancelNative: jest.fn() }));
jest.mock('../../services', () => ({
  clientForHost: jest.fn(async () => ({ appIconSpec: (id: string) => ({ url: `https://pc/v1/apps/${id}/icon`, headers: {}, pin: 'pin' }) })),
}));

const fetchNative = fetchToFileNative as jest.Mock;
const host = { id: 'h1', label: 'PC', address: 'pc:8765' } as never;
const enc = (s: string) => new TextEncoder().encode(s);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** Makes the next native fetch write [body] to the destination and answer [status]. */
function serve(status: number, body?: Uint8Array) {
  fetchNative.mockImplementationOnce(async (_id: string, _url: string, _h: unknown, _pin: unknown, dest: string) => {
    if (body) mockFiles.set(`file://${dest}`, body);
    return { status, retryAfter: null, bytes: body?.length ?? 0 };
  });
}

beforeEach(() => {
  mockFiles.clear();
  fetchNative.mockReset();
});

describe('classifyIcon', () => {
  it('knows a PNG by its signature and an SVG by its tag', () => {
    expect(classifyIcon(PNG)).toBe('png');
    expect(classifyIcon(enc('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('svg');
    expect(classifyIcon(enc('<html><script>alert(1)</script></html>'))).toBeNull();
    expect(classifyIcon(new Uint8Array())).toBeNull();
  });
});

describe('appIcons.request', () => {
  it('returns the file of a PNG icon', async () => {
    serve(200, PNG);
    const icon = await appIcons.request(host, 'app_a').promise;
    expect(icon).toEqual({ kind: 'png', uri: expect.stringContaining('/cache/app-icons/') });
  });

  it('keeps an SVG icon as a .svg file', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>';
    serve(200, enc(svg));
    const icon = await appIcons.request(host, 'app_svg').promise;
    expect(icon).toEqual({ kind: 'svg', uri: expect.stringMatching(/\/cache\/app-icons\/[^/]+\.svg$/) });
    expect(new TextDecoder().decode(mockFiles.get(icon!.uri))).toBe(svg);
    expect(mockFiles.size).toBe(1); // the download target is gone
  });

  it('drops an SVG over the size limit', async () => {
    serve(200, enc(`<svg>${'x'.repeat(600 * 1024)}</svg>`));
    expect(await appIcons.request(host, 'app_big').promise).toBeNull();
    expect(mockFiles.size).toBe(0);
  });

  it('is null for an app with no icon, a denied device and an unreadable body', async () => {
    serve(404);
    expect(await appIcons.request(host, 'app_none').promise).toBeNull();
    serve(403);
    expect(await appIcons.request(host, 'app_denied').promise).toBeNull();
    serve(200, enc('not an image'));
    expect(await appIcons.request(host, 'app_junk').promise).toBeNull();
    expect(mockFiles.size).toBe(0); // the junk file is not kept
  });

  it('asks the agent once for an icon it already has', async () => {
    serve(200, PNG);
    await appIcons.request(host, 'app_once').promise;
    await appIcons.request(host, 'app_once').promise;
    expect(fetchNative).toHaveBeenCalledTimes(1);
  });

  it('shares one fetch between two views asking at the same time', async () => {
    serve(200, PNG);
    const [a, b] = await Promise.all([appIcons.request(host, 'app_same').promise, appIcons.request(host, 'app_same').promise]);
    expect(a).toEqual(b);
    expect(fetchNative).toHaveBeenCalledTimes(1);
  });
});
