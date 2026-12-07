import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import type { Host } from '../../core/models/host';
import { patchSnapshot } from '../../core/reachability';
import type { MemoryListingBackend } from '../../core/storage/listingCache';
import { ExplorerScreen } from './ExplorerScreen';
import { explorerFor } from './useExplorer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = '/srv/share';
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const mockVisibility = { hideDotfiles: true, hiddenExtensions: new Set<string>(), hiddenNames: new Set<string>() };
const mockCache: { current?: unknown } = {};
// A fake computer whose folder listing can be switched to failing.
const mockPc = { down: false };

// Boundaries only: icons, navigation, native modules, the computer's client and checks, device storage and child views.
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('expo-clipboard', () => ({}));
jest.mock('expo-router', () => ({ useFocusEffect: () => {}, useRouter: () => ({ push: jest.fn() }) }));
jest.mock('../../core/native', () => ({ eventStreamNative: {}, transfers: { subscribe: () => () => {} } }));
jest.mock('../../services', () => {
  const { ListingCache, MemoryListingBackend } = jest.requireActual('../../core/storage/listingCache');
  return {
    clientForHost: async () => ({
      list: async (path: string) => {
        if (mockPc.down) throw new Error('down');
        return { path, entries: [{ name: 'a.txt', path: `${path}/a.txt`, isDir: false, isSymlink: false }] };
      },
    }),
    listingBackend: new MemoryListingBackend(),
    get listingCache() {
      mockCache.current ??= new ListingCache(this.listingBackend, undefined, () => Date.now());
      return mockCache.current;
    },
  };
});
jest.mock('../../core/agentEvents', () => ({ connectAgentEvents: () => () => {} }));
jest.mock('../hosts/reachabilityMonitor', () => ({ watchHost: () => () => {}, updateWatchedHost: () => {}, refreshHost: () => {} }));
jest.mock('../../state/settings', () => ({
  useSettings: (pick: (s: unknown) => unknown) => pick({ state: { app: { foldersFirst: true } } }),
  useResolvedView: () => ({ sort: { field: 'name', ascending: true }, gridView: false, density: 'comfortable' }),
  useResolvedVisibility: () => mockVisibility,
}));
jest.mock('../../state/collections', () => ({ useCollections: Object.assign(() => ({ favorites: [], pins: [], bookmarks: [] }), { getState: () => ({ pins: [] }) }), isPinned: () => false }));
jest.mock('../../design/theme', () => ({ useScheme: () => ({}), useRoles: () => ({}) }));
jest.mock('../../design/components', () => {
  const { createElement: el } = jest.requireActual('react');
  return {
    OfflineBanner: (p: { text: string }) => el('OfflineBanner', { text: p.text }),
    Button: () => null,
    Chip: () => null,
    Pressable: () => null,
    Text: () => null,
    useDialogs: () => ({}),
    useToast: () => ({}),
  };
});
jest.mock('../offline/offlineDeps', () => ({ offlineDeps: {} }));
jest.mock('../offline/offlineBodies', () => ({}));
jest.mock('../offline/pinSync', () => ({ pinSyncPending: () => false }));
jest.mock('../preview/previewFile', () => ({}));
jest.mock('../preview/previewKind', () => ({ isPreviewable: () => false }));
jest.mock('../preview/useExternalActions', () => ({ useExternalActions: () => ({}) }));
jest.mock('../preview/session', () => ({ usePreviewSession: () => () => {} }));
jest.mock('../transfers/enqueueDownloads', () => ({}));
const mockBarProps: Record<string, Record<string, unknown>> = {};
jest.mock('./Bars', () => new Proxy({}, { get: (_t, name: string) => (props: Record<string, unknown>) => { mockBarProps[name] = props; return null; } }));
jest.mock('./BatchRenameSheet', () => ({ BatchRenameSheet: () => null }));
jest.mock('./Breadcrumb', () => ({ BreadcrumbBar: () => null }));
jest.mock('./CommandPalette', () => ({ CommandPalette: () => null }));
jest.mock('./CreateMenu', () => ({ CreateMenu: () => null }));
jest.mock('./DestinationPicker', () => ({ DestinationPicker: () => null }));
jest.mock('./RelayCopySheet', () => ({ RelayCopySheet: () => null }));
jest.mock('./EntryGridCell', () => new Proxy({}, { get: () => () => null }));
jest.mock('./EntryTile', () => ({ EntryTile: () => null }));
const mockStatus: { current?: { actions: { label: string; onPress: () => void; busy?: boolean }[] } } = {};
jest.mock('./FolderStates', () => new Proxy({}, { get: (_t, name: string) => (props: never) => { if (name === 'StatusBlock') mockStatus.current = props; return null; } }));
jest.mock('./Thumbnail', () => ({ useThumbsDenied: () => false }));
jest.mock('./thumbnails', () => ({ thumbnails: {} }));
jest.mock('./MetaSheet', () => ({ MetaSheet: () => null }));
jest.mock('./Sheets', () => new Proxy({}, { get: () => () => null }));
jest.mock('./ToolsRow', () => ({ ToolsRow: () => null }));
jest.mock('./useFileActions', () => ({ useFileActions: () => new Proxy({}, { get: () => () => {} }) }));
jest.mock('./useFileCapabilities', () => ({ useFileCapabilities: () => undefined, refreshFileCapabilities: () => {} }));

const { listingBackend } = jest.requireMock('../../services') as { listingBackend: MemoryListingBackend };

let seq = 0;
let host: Host;
let root: ReactTestRenderer | null = null;

const settle = () => act(() => jest.advanceTimersByTimeAsync(0));
const banners = () => root!.root.findAll((n) => String(n.type) === 'OfflineBanner').map((n) => n.props.text as string);
const computerStops = (lastSeen: Date) => act(async () => patchSnapshot(host.id, { checking: false, health: null, checkedAt: new Date(), lastSeen }));

async function openFolder(initialPath?: string) {
  await act(async () => {
    root = create(createElement(ExplorerScreen, { host, rootPath: ROOT, initialPath }));
  });
  await settle();
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 11, 1, 12) });
  mockPc.down = false;
  host = { id: `explorer-${++seq}`, label: 'Studio PC', address: '192.168.1.20:8765' } as Host;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  jest.useRealTimers();
});

describe('the open folder says when the computer goes offline', () => {
  it('shows the banner without a refresh, and drops it when the computer is back', async () => {
    await openFolder(`${ROOT}/Docs`);
    expect(banners()).toEqual([]);
    await computerStops(new Date(Date.now() - 5 * MINUTE_MS));
    expect(banners()).toHaveLength(1);
    expect(banners()[0]).toContain('Offline · last seen 5m ago');
    await act(async () => patchSnapshot(host.id, { health: { name: 'pc' } as never, checkedAt: new Date() }));
    expect(banners()).toEqual([]);
  });

  it('grays what needs the computer in a selection', async () => {
    await openFolder();
    await act(async () => explorerFor(host, ROOT).toggleSelect(`${ROOT}/a.txt`));
    expect(mockBarProps.SelectionBar.offline).toBe(false);
    await computerStops(new Date(Date.now() - MINUTE_MS));
    expect(mockBarProps.SelectionBar.offline).toBe(true);
    const off = (mockBarProps.SelectionBar.tools as { key: string; disabled?: boolean }[]).filter((c) => c.disabled).map((c) => c.key);
    expect(off).toEqual(['dup', 'moveTo', 'copyTo', 'relay']);
  });

  it('says how long ago the listing on screen was read', async () => {
    await openFolder();
    await act(() => jest.advanceTimersByTimeAsync(8 * MINUTE_MS));
    await computerStops(new Date(Date.now() - 5 * MINUTE_MS));
    expect(banners()).toEqual(['Offline · last seen 5m ago · Cached, as of 8m ago']);
  });

  it('dates an old cached listing opened while the computer is down, before any check has confirmed it', async () => {
    const entries = [{ name: 'old.txt', path: `${ROOT}/old.txt`, isDir: false, isSymlink: false }];
    await listingBackend.put(host.id, ROOT, JSON.stringify(entries), Date.now() - 9 * DAY_MS);
    mockPc.down = true;
    await openFolder();
    expect(banners()).toEqual(['Offline · Cached, as of 22 Nov 2026']);
  });

  it('counts the age from the latest quiet refresh', async () => {
    await openFolder();
    await act(() => jest.advanceTimersByTimeAsync(8 * MINUTE_MS));
    await act(() => explorerFor(host, ROOT).quietRefresh());
    await act(() => jest.advanceTimersByTimeAsync(2 * MINUTE_MS));
    await computerStops(new Date(Date.now() - MINUTE_MS));
    expect(banners()).toEqual(['Offline · last seen 1m ago · Cached, as of 2m ago']);
  });

  it('shows a spinner on the folder error Retry for at least 700 ms', async () => {
    mockPc.down = true;
    await openFolder();
    const retry = () => mockStatus.current!.actions[0];
    expect(retry().busy).toBeFalsy();
    await act(async () => retry().onPress());
    expect(retry().busy).toBe(true);
    await act(() => jest.advanceTimersByTimeAsync(800));
    expect(retry().busy).toBe(false);
  });

  it('claims no cached files for a folder that could not be listed at all', async () => {
    mockPc.down = true;
    await computerStops(new Date(Date.now() - 5 * MINUTE_MS));
    await openFolder();
    expect(banners()).toEqual([]);
  });
});
