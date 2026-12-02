import { keyValue } from '../../services';
import { readRelayState } from './relayCopy';

jest.mock('../../core/native', () => ({ transfers: { list: jest.fn(), remove: jest.fn() } }));
jest.mock('../../services', () => ({
  clientForHost: jest.fn(),
  hostStore: {},
  keyValue: { get: jest.fn(), set: jest.fn(), remove: jest.fn() },
}));
jest.mock('./enqueueDownloads', () => ({ enqueueDownloads: jest.fn() }));
jest.mock('./enqueueUploads', () => ({ currentAddress: jest.fn(), enqueueUploadTransfer: jest.fn() }));

describe('readRelayState', () => {
  it('reads a corrupt saved job list as empty instead of failing every read', async () => {
    (keyValue.get as jest.Mock).mockResolvedValue('{');
    await expect(readRelayState()).resolves.toEqual({ jobs: [], records: [] });
  });
});
