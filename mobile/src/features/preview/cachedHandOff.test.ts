import type { Entry } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { fetchToFileNative, shareFileExternal } from '../../core/native';
import { saveFromPreviewCache } from '../transfers/enqueueDownloads';
import { openEntryWith, shareEntry } from './externalFiles';

const mockCopy = jest.fn(() => Promise.resolve());
let mockCached = true;
jest.mock('expo-file-system', () => ({
  Directory: class {
    exists = true;
    create() {}
    list() {
      return [];
    }
  },
  File: class {
    get exists() {
      return mockCached;
    }
    uri = 'file:///cache/preview/x.txt';
    copy = mockCopy;
  },
  Paths: { cache: 'file:///cache', document: 'file:///doc' },
}));
jest.mock('../../core/native', () => ({ fetchCancelNative: jest.fn(), fetchToFileNative: jest.fn(), shareFileExternal: jest.fn(async () => true), openFileExternal: jest.fn(async () => true), transfers: { enqueue: jest.fn(), recordDone: jest.fn(async () => {}) } }));
jest.mock('../offline/offlineDeps', () => ({ offlineDeps: {} }));
jest.mock('../offline/offlineBodies', () => ({ keepOfflineCopy: jest.fn(), restoreOfflineCopy: jest.fn(async () => false) }));
jest.mock('../../services', () => ({ clientForHost: async () => ({ downloadSpec: () => ({ url: 'https://pc/file', headers: {}, pin: 'p' }) }) }));

const host = { id: 'h', label: 'PC', address: '10.0.0.2:8765' } as Host;
const entry = { name: 'readme.md', path: '/readme.md', size: 3 } as Entry;

beforeEach(() => {
  mockCached = true;
  jest.clearAllMocks();
});

describe('a file already open in the preview', () => {
  it('is shared from its copy on the phone, without asking the computer', async () => {
    let copied = false;
    mockCopy.mockImplementationOnce(() => new Promise<void>((r) => setTimeout(() => ((copied = true), r()), 5)));
    expect(await shareEntry(host, entry)).toBe(true);
    expect(copied).toBe(true); // the share waited for the copy to finish
    expect(mockCopy).toHaveBeenCalledTimes(1);
    expect(fetchToFileNative).not.toHaveBeenCalled();
    expect(shareFileExternal).toHaveBeenCalledTimes(1);
  });

  it('is opened in another app from its copy on the phone', async () => {
    expect(await openEntryWith(host, entry)).toBe(true);
    expect(fetchToFileNative).not.toHaveBeenCalled();
  });

  it('is saved from its copy on the phone', async () => {
    expect(await saveFromPreviewCache(host, entry)).toBe(true);
    expect(mockCopy).toHaveBeenCalledTimes(1);
  });

  it('is not saved from a copy that does not exist', async () => {
    mockCached = false;
    expect(await saveFromPreviewCache(host, entry)).toBe(false);
    expect(mockCopy).not.toHaveBeenCalled();
  });
});
