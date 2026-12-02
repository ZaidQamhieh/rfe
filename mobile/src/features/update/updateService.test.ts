import { checkForUpdate } from './updateService';
import { manifestSignatureOk, parseRelease, isUpdateAvailable } from './updateLogic';

jest.mock('expo-file-system', () => ({ Directory: jest.fn(), File: jest.fn(), Paths: { cache: '' } }));
jest.mock('../../core/native', () => ({
  canInstallPackages: jest.fn(),
  installApk: jest.fn(),
  openInstallSettings: jest.fn(),
  publicDownload: jest.fn(),
  sha256File: jest.fn(),
  appBuild: jest.fn(async () => 1),
}));
jest.mock('../../services', () => ({ keyValue: { get: jest.fn(), set: jest.fn() } }));
jest.mock('./updateLogic', () => ({
  ...jest.requireActual('./updateLogic'),
  manifestSignatureOk: jest.fn(),
  parseRelease: jest.fn(() => ({ versionCode: 2 })),
  isUpdateAvailable: jest.fn(() => true),
}));

const reply = (text: string) => ({ ok: true, status: 200, text: async () => text });

describe('checkForUpdate', () => {
  beforeEach(() => {
    jest.mocked(manifestSignatureOk).mockReset();
    jest.mocked(parseRelease).mockClear();
    jest.mocked(isUpdateAvailable).mockClear();
    global.fetch = jest.fn(async () => reply('{"a":1}')) as unknown as typeof fetch;
  });

  it('re-fetches once when a release lands between the manifest and signature fetches', async () => {
    jest.mocked(manifestSignatureOk).mockReturnValueOnce(false).mockReturnValueOnce(true);
    await expect(checkForUpdate()).resolves.toEqual({ versionCode: 2 });
    expect(global.fetch).toHaveBeenCalledTimes(4);
  });

  it('still fails when the signature is wrong on the second try too', async () => {
    jest.mocked(manifestSignatureOk).mockReturnValue(false);
    await expect(checkForUpdate()).rejects.toThrow('not signed by the project');
    expect(global.fetch).toHaveBeenCalledTimes(4);
  });
});
