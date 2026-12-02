import type { Host } from '../../core/models/host';
import { useActiveHost } from '../../state/activeHost';
import type { Entry } from '../../core/api/models';
import { usePreviewSession } from '../preview/session';
import { openSearchResult, revealInExplorer } from './reveal';
import { parentPathOf } from './paths';

jest.mock('../../state/activeHost', () => {
  const state = { active: null as unknown, setActive: (a: unknown) => (state.active = a) };
  return { useActiveHost: { getState: () => state } };
});

describe('parentPathOf', () => {
  it('returns the containing folder for POSIX and Windows paths', () => {
    expect(parentPathOf('/a/b/c.txt')).toBe('/a/b');
    expect(parentPathOf('/c.txt')).toBe('/');
    expect(parentPathOf('C:\\a\\b.txt')).toBe('C:\\a');
    expect(parentPathOf('/')).toBe('/');
  });
});

describe('revealInExplorer', () => {
  it('points the Files tab at the result folder and dismisses to it', () => {
    const host = { id: 'h', label: 'PC', address: 'a' } as Host;
    const dismissed: string[] = [];
    revealInExplorer({ dismissTo: (p: string) => void dismissed.push(p), push: () => {} }, host, '/r/docs/a.txt', '/r');
    expect((useActiveHost.getState() as unknown as { active: unknown }).active).toEqual({ host, health: null, rootPath: '/r', initialPath: '/r/docs' });
    expect(dismissed).toEqual(['/files']);
  });
});

describe('openSearchResult', () => {
  const host = { id: 'h', label: 'PC', address: 'a' } as Host;
  const nav = () => {
    const log: string[] = [];
    return { log, router: { dismissTo: (p: string) => void log.push('dismiss ' + p), push: (p: string) => void log.push('push ' + p) } };
  };

  it('opens a file in the preview, keeping the results screen underneath for Back', () => {
    const { log, router } = nav();
    const file = { path: '/r/docs/readme.md', name: 'readme.md', isDir: false } as Entry;
    openSearchResult(router, host, file, '/r');
    expect(log).toEqual(['push /preview']);
    expect(usePreviewSession.getState().session).toMatchObject({ host, entries: [file], index: 0 });
  });

  it('shows a folder in the Files tab', () => {
    const { log, router } = nav();
    openSearchResult(router, host, { path: '/r/docs', name: 'docs', isDir: true } as Entry, '/r');
    expect(log).toEqual(['dismiss /files']);
  });
});
