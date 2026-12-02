import type { Entry, Listing } from '../../core/api/models';
import { defaultVisibility } from '../../core/visibility';
import { createDestinationPicker, destinationError, pickerPath } from './destinationPicker';
import { AgentApiError } from '../../core/api/agentClient';
import { t } from '../../i18n';

const dir = (path: string): Entry => ({ name: path.split('/').pop()!, path, isDir: true, isSymlink: false });
const file = (path: string): Entry => ({ name: path.split('/').pop()!, path, isDir: false, isSymlink: false });

function setup(pages: Record<string, Listing[]>, startPath = '/a/b', roots: string[] = []) {
  const calls: string[] = [];
  const gates = new Map<string, () => void>();
  const created: string[] = [];
  const picker = createDestinationPicker({
    hostId: 'h',
    startPath,
    roots: async () => roots,
    visibility: defaultVisibility,
    humanize: (e) => (e as Error).message,
    getClient: async () => ({
      async list(path, o = {}) {
        calls.push(`${path}@${o.cursor ?? ''}`);
        const gate = gates.get(path);
        if (gate === undefined && gates.has(path)) await new Promise<void>((r) => gates.set(path, r));
        const p = pages[path];
        if (!p) throw new Error(`no ${path}`);
        return p[o.cursor ? Number(o.cursor) : 0];
      },
      async createFolder(path) {
        created.push(path);
        return dir(path);
      },
    }),
  });
  return { picker, calls, created, gates };
}

describe('destination picker', () => {
  it('keeps a failed next page in loadMoreError until the next page loads', async () => {
    let fail = true;
    const picker = createDestinationPicker({
      hostId: 'h',
      startPath: '/a/b',
      roots: async () => [],
      visibility: defaultVisibility,
      humanize: (e) => (e as Error).message,
      getClient: async () => ({
        async list(path, o = {}) {
          if (o.cursor && fail) throw new Error('boom');
          return o.cursor ? { path, entries: [dir('/a/b/y')] } : { path, entries: [dir('/a/b/x')], nextCursor: '1' };
        },
        async createFolder(path) {
          return dir(path);
        },
      }),
    });
    await picker.load();
    await picker.loadMore();
    expect(picker.getState().loadMoreError).toBe('boom');
    expect(picker.getState().loadingMore).toBe(false);
    expect(picker.getState().folders.map((f) => f.name)).toEqual(['x']);
    fail = false;
    await picker.loadMore();
    expect(picker.getState().loadMoreError).toBeNull();
    expect(picker.getState().folders.map((f) => f.name)).toEqual(['x', 'y']);
  });

  it('starts on the given path and lists only visible folders', async () => {
    const { picker } = setup({ '/a/b': [{ path: '/a/b', entries: [dir('/a/b/x'), file('/a/b/f'), dir('/a/b/.hidden')] }] });
    expect(picker.getState().pathStack).toEqual(['/', '/a', '/a/b']);
    await picker.load();
    expect(picker.getState().folders.map((f) => f.name)).toEqual(['x']);
  });

  it('pages, navigates and jumps back through the breadcrumb', async () => {
    const { picker, calls } = setup({
      '/a/b': [
        { path: '/a/b', entries: [dir('/a/b/x')], nextCursor: '1' },
        { path: '/a/b', entries: [dir('/a/b/y')] },
      ],
      '/a/b/x': [{ path: '/a/b/x', entries: [] }],
      '/a': [{ path: '/a', entries: [dir('/a/b')] }],
    });
    await picker.load();
    await picker.loadMore();
    expect(picker.getState().folders.map((f) => f.name)).toEqual(['x', 'y']);
    expect(picker.getState().nextCursor).toBeNull();
    picker.navigate('/a/b/x');
    await new Promise((r) => setTimeout(r, 0));
    expect(pickerPath(picker.getState())).toBe('/a/b/x');
    picker.navigateTo(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(pickerPath(picker.getState())).toBe('/a');
    expect(calls).toEqual(['/a/b@', '/a/b@1', '/a/b/x@', '/a@']);
  });

  it('a stale response for a folder the user left never overwrites the current one', async () => {
    const { picker, gates } = setup({
      '/a/b': [{ path: '/a/b', entries: [dir('/a/b/old')] }],
      '/a': [{ path: '/a', entries: [dir('/a/fresh')] }],
    });
    gates.set('/a/b', undefined as never);
    const slow = picker.load();
    picker.navigateTo(1);
    await new Promise((r) => setTimeout(r, 0));
    gates.get('/a/b')?.();
    await slow;
    expect(picker.getState().folders.map((f) => f.name)).toEqual(['fresh']);
  });

  it('creates a folder in the current directory and reloads', async () => {
    const { picker, created } = setup({ '/a/b': [{ path: '/a/b', entries: [] }] });
    await picker.createFolder('new');
    expect(created).toEqual(['/a/b/new']);
  });

  it('offers no folder above the shared folder it is in', async () => {
    const { picker, calls } = setup({ '/srv/shared/docs': [{ path: '/srv/shared/docs', entries: [] }], '/srv/shared': [{ path: '/srv/shared', entries: [] }] }, '/srv/shared/docs', ['/srv/shared']);
    await picker.load();
    expect(picker.getState().pathStack).toEqual(['/srv/shared', '/srv/shared/docs']);
    picker.navigateTo(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(pickerPath(picker.getState())).toBe('/srv/shared');
    expect(calls).toEqual(['/srv/shared/docs@', '/srv/shared@']);
  });

  it('opens the first shared folder when the start folder is outside all of them', async () => {
    const { picker, calls } = setup({ '/srv/shared': [{ path: '/srv/shared', entries: [] }] }, '/', ['/srv/shared', '/srv/other']);
    await picker.load();
    expect(picker.getState().pathStack).toEqual(['/srv/shared']);
    expect(calls).toEqual(['/srv/shared@']);
  });

  it('starts a Windows breadcrumb at the shared folder, ignoring letter case', async () => {
    const { picker } = setup({ 'c:\\users\\me\\Shared\\x': [{ path: 'x', entries: [] }] }, 'c:\\users\\me\\Shared\\x', ['C:\\Users\\me\\Shared']);
    await picker.load();
    expect(picker.getState().pathStack).toEqual(['C:\\Users\\me\\Shared', 'c:\\users\\me\\Shared\\x']);
  });

  it('keeps the whole breadcrumb of a network-share path when the computer restricts nothing', async () => {
    const path = '\\\\nas\\media\\films';
    const { picker } = setup({ [path]: [{ path, entries: [] }] }, path);
    await picker.load();
    expect(picker.getState().pathStack).toEqual(['\\\\nas\\media\\', path]);
  });

  it('reads the shared folders again on retry when reading them failed', async () => {
    let fail = true;
    const picker = createDestinationPicker({
      hostId: 'h',
      startPath: '/a/b',
      roots: async () => {
        if (fail) throw new Error('offline');
        return ['/a'];
      },
      visibility: defaultVisibility,
      humanize: (e) => (e as Error).message,
      getClient: async () => ({
        async list(path) {
          return { path, entries: [] };
        },
        async createFolder(path) {
          return dir(path);
        },
      }),
    });
    await picker.load();
    expect(picker.getState().error).toBe('offline');
    expect(picker.getState().rootsKnown).toBe(false);
    fail = false;
    await picker.load();
    expect(picker.getState().error).toBeNull();
    expect(picker.getState().rootsKnown).toBe(true);
    expect(picker.getState().pathStack).toEqual(['/a', '/a/b']);
  });

  it('names the reason when the computer refuses a folder, and leaves other errors as they were', () => {
    expect(destinationError(new AgentApiError(403, 'FORBIDDEN', 'forbidden'))).toBe(t('destinationRefused'));
    expect(destinationError(new Error('disk full'))).toBe('disk full');
  });

  it('reports a load failure without dropping the path', async () => {
    const { picker } = setup({});
    await picker.load();
    expect(picker.getState().error).toBe('no /a/b');
    expect(pickerPath(picker.getState())).toBe('/a/b');
  });
});
