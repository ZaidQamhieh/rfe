import { transfers } from '../../core/native';
import { enqueueDownloads } from './enqueueDownloads';

// Android's File.uri goes through java.net.URI, which rejects a raw "[" or "]" in the name (found on the phone).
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
    private readonly dir: Directory;
    private readonly name: string;
    constructor(dir: Directory, name: string) {
      this.dir = dir;
      this.name = name;
    }
    get uri(): string {
      if (/[[\]]/.test(this.name)) throw new Error('Illegal character in path');
      return `${this.dir.uri}/${encodeURIComponent(this.name)}`;
    }
  }
  return { File, Directory, Paths: { document: '/doc' } };
});
jest.mock('../../core/native', () => ({ transfers: { enqueue: jest.fn(), recordDone: jest.fn(async () => undefined) } }));
jest.mock('../../services', () => ({ clientForHost: jest.fn(async () => ({ activeAddress: 'pc:8765' })) }));

const host = { id: 'h1', label: 'PC', address: 'pc:8765' };
const enqueue = transfers.enqueue as jest.Mock;

beforeEach(() => enqueue.mockReset());

describe('enqueueDownloads', () => {
  it('keeps the file name and queues a name with brackets', async () => {
    const name = '[SubsPlease] Dragon Ball Super - 01 (1080p) [B3FEF9B7].mkv';
    const ids = await enqueueDownloads(host as never, [`/home/zaid/Downloads/${name}`]);
    expect(ids).toHaveLength(1);
    const dest = enqueue.mock.calls[0][4] as string;
    expect(dest.endsWith(`/${ids[0]}/${name}`)).toBe(true);
  });

  it('still queues an ordinary name', async () => {
    await enqueueDownloads(host as never, ['/x/a b.txt']);
    expect((enqueue.mock.calls[0][4] as string).endsWith('/a b.txt')).toBe(true);
  });
});
