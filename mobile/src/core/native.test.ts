const mockPublicDownload = jest.fn();

jest.mock('expo-crypto', () => ({ getRandomBytes: jest.fn() }));
jest.mock('../../modules/rfe-transport/src/RfeTransportModule', () => ({
  __esModule: true,
  default: { publicDownload: (...args: unknown[]) => mockPublicDownload(...args) },
}));

import { publicDownload } from './native';

describe('publicDownload', () => {
  beforeEach(() => mockPublicDownload.mockReset());

  it('starts over from byte 0 when the server ignores the resume', async () => {
    mockPublicDownload
      .mockRejectedValueOnce(Object.assign(new Error('range'), { code: 'ERR_RANGE' }))
      .mockResolvedValueOnce(undefined);
    await publicDownload('id', 'https://example.test/a.apk', '/tmp/a.part', 400);
    expect(mockPublicDownload.mock.calls.map((c) => c[3])).toEqual([400, 0]);
  });

  it('rethrows other failures without a second attempt', async () => {
    mockPublicDownload.mockRejectedValueOnce(Object.assign(new Error('network'), { code: 'E_NET' }));
    await expect(publicDownload('id', 'https://example.test/a.apk', '/tmp/a.part', 400)).rejects.toThrow('network');
    expect(mockPublicDownload).toHaveBeenCalledTimes(1);
  });
});
