import { SHARE_EXPIRY_DEFAULT_INDEX, SHARE_EXPIRY_PRESETS, sharedFiles } from './shareLogic';

const f = (path: string, fileName = 'a.txt', size: number | null = 5) => ({ path, fileName, size });

test('keeps file URIs and adds the scheme to bare paths', () => {
  expect(sharedFiles([f('file:///c/a.txt'), f('/c/b.txt', 'b.txt', null)])).toEqual([
    { name: 'a.txt', uri: 'file:///c/a.txt', size: 5 },
    { name: 'b.txt', uri: 'file:///c/b.txt', size: undefined },
  ]);
});

test('drops content URIs and empty paths, tolerates null', () => {
  expect(sharedFiles([f('content://x/1'), f('')])).toEqual([]);
  expect(sharedFiles(null)).toEqual([]);
});

test('the library gives raw paths, so characters a URI treats specially are encoded', () => {
  expect(sharedFiles([f('file:///c/report #1.pdf', 'report #1.pdf'), f('/c/why? 100%.txt', '')])).toEqual([
    { name: 'report #1.pdf', uri: 'file:///c/report%20%231.pdf', size: 5 },
    { name: 'why? 100%.txt', uri: 'file:///c/why%3F%20100%25.txt', size: 5 },
  ]);
});

test('falls back to the last path segment for a missing name', () => {
  expect(sharedFiles([f('file:///c/my%20doc.pdf', '')])[0].name).toBe('my%20doc.pdf');
});

test('a shared name cannot climb out of the folder or the staging directory', () => {
  expect(sharedFiles([f('file:///c/x.txt', '../../etc/passwd')])[0].name).toBe('passwd');
  expect(sharedFiles([f('file:///c/x.txt', '..\\..\\evil.exe')])[0].name).toBe('evil.exe');
  expect(sharedFiles([f('file:///c/..%2F..%2Fsecret.txt', '')])[0].name).toBe('..%2F..%2Fsecret.txt');
  expect(sharedFiles([f('file:///c/x.txt', '..')])[0].name).toBe('file');
});

test('a bare percent sign in the path does not throw', () => {
  expect(sharedFiles([f('file:///c/100%.txt', '')])[0].name).toBe('100%.txt');
});

test('share expiry presets are 1 hour, 1 day and 1 week, ascending, none above the agent cap', () => {
  expect(SHARE_EXPIRY_PRESETS.map((p) => p.seconds)).toEqual([3600, 86400, 604800]);
  expect(Math.max(...SHARE_EXPIRY_PRESETS.map((p) => p.seconds))).toBeLessThanOrEqual(7 * 24 * 3600);
});

test('a new share link defaults to the 1 day preset', () => {
  expect(SHARE_EXPIRY_PRESETS[SHARE_EXPIRY_DEFAULT_INDEX].seconds).toBe(86400);
});

test('share expiry presets are labelled from the string table', () => {
  expect(SHARE_EXPIRY_PRESETS.map((p) => p.label)).toEqual(['1 hour', '1 day', '1 week']);
});
