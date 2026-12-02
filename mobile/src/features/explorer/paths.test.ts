import {
  basenameOf,
  buildPathStack,
  buildPathStackWithinRoot,
  comparablePath,
  crumbLabel,
  dedupedName,
  joinRemotePath,
  parentDirOf,
  parentPathOf,
  renameDestination,
  splitNameExt,
} from './paths';

describe('parents and joins keep the path style', () => {
  test('a drive root is its own parent and a child of a drive keeps the backslash', () => {
    expect(parentDirOf('C:\\')).toBe('C:\\');
    expect(parentDirOf('C:\\a')).toBe('C:\\');
    expect(parentDirOf('C:\\a\\b')).toBe('C:\\a');
  });
  test('the parent of a top level POSIX entry is the root, and the root stays the root', () => {
    expect(parentDirOf('/a')).toBe('/');
    expect(parentDirOf('/')).toBe('/');
    expect(parentDirOf('/a/b c/d')).toBe('/a/b c');
  });
  test('a backslash inside a POSIX name is part of the name', () => {
    expect(basenameOf('/home/x/a\\b.txt')).toBe('a\\b.txt');
    expect(parentDirOf('/home/x/a\\b.txt')).toBe('/home/x');
    expect(crumbLabel(['/', '/home', '/home/a\\b'], 2)).toBe('a\\b');
  });
  test('joining onto a root or a folder with a trailing separator makes one separator', () => {
    expect(joinRemotePath('/', 'x')).toBe('/x');
    expect(joinRemotePath('', 'x')).toBe('/x');
    expect(joinRemotePath('/a/', 'x')).toBe('/a/x');
    expect(joinRemotePath('C:\\', 'x')).toBe('C:\\x');
    expect(joinRemotePath('C:\\a', 'x')).toBe('C:\\a\\x');
  });
  test('renaming keeps the folder', () => {
    expect(renameDestination('/a/b/c.txt', 'd.txt')).toBe('/a/b/d.txt');
    expect(renameDestination('C:\\a\\c.txt', 'd.txt')).toBe('C:\\a\\d.txt');
    expect(renameDestination('/c.txt', 'caf\u00e9 \u65e5\u672c.txt')).toBe('/caf\u00e9 \u65e5\u672c.txt');
  });
});

describe('path stacks', () => {
  test('doubled and trailing separators do not make empty steps', () => {
    expect(buildPathStack('/a//b/')).toEqual(['/', '/a', '/a/b']);
    expect(buildPathStack('/')).toEqual(['/']);
  });
  test('a UNC share is one root, and its parent is that root', () => {
    expect(buildPathStack('\\\\host\\share\\a\\b')).toEqual(['\\\\host\\share\\', '\\\\host\\share\\a', '\\\\host\\share\\a\\b']);
    expect(parentPathOf('\\\\host\\share\\a')).toBe('\\\\host\\share\\');
  });
  test('slashes and backslashes mix in a Windows path', () => {
    expect(buildPathStack('C:/a/b')).toEqual(['C:\\', 'C:\\a', 'C:\\a\\b']);
  });
  test('an entry at the root has the root as its parent, and a root has itself', () => {
    expect(parentPathOf('/a')).toBe('/');
    expect(parentPathOf('/')).toBe('/');
  });
  test('a deep link outside the jail stays at the jail, one inside opens the folder', () => {
    expect(buildPathStackWithinRoot('/srv/share', '/etc/passwd')).toEqual(['/srv/share']);
    expect(buildPathStackWithinRoot('/srv/share', '/srv/share/a/b')).toEqual(['/srv/share', '/srv/share/a', '/srv/share/a/b']);
    expect(buildPathStackWithinRoot('/srv/share', '/srv/sharex/a')).toEqual(['/srv/share']);
    expect(buildPathStackWithinRoot('C:\\Data', 'c:\\data\\x')).toEqual(['C:\\Data', 'c:\\data\\x']);
  });
});

describe('names', () => {
  test('stem and extension split at the last dot only when it is inside the name', () => {
    expect(splitNameExt('a.tar.gz')).toEqual({ stem: 'a.tar', ext: '.gz' });
    expect(splitNameExt('.bashrc')).toEqual({ stem: '.bashrc', ext: '' });
    expect(splitNameExt('end.')).toEqual({ stem: 'end.', ext: '' });
    expect(splitNameExt('')).toEqual({ stem: '', ext: '' });
  });
  test('a taken name gets the next free number, skipping numbers already used', () => {
    expect(dedupedName('a.txt', new Set())).toBe('a.txt');
    expect(dedupedName('a.txt', new Set(['a.txt']))).toBe('a (1).txt');
    expect(dedupedName('a.txt', new Set(['a.txt', 'a (1).txt', 'a (2).txt']))).toBe('a (3).txt');
    expect(dedupedName('.env', new Set(['.env']))).toBe('.env (1)');
    expect(dedupedName('a (1).txt', new Set(['a (1).txt']))).toBe('a (1) (1).txt');
  });
  test('comparing paths ignores separator style, trailing separators and, when asked, case', () => {
    expect(comparablePath('C:\\A\\B\\', true)).toBe('c:/a/b');
    expect(comparablePath('/a/b//')).toBe('/a/b');
    expect(comparablePath('/A')).not.toBe(comparablePath('/a'));
  });
});
