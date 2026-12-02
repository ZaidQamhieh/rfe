import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import type { Host } from '../../core/models/host';
import { useActiveHost } from '../../state/activeHost';
import { currentPath } from '../explorer/explorerStore';
import { explorerFor } from '../explorer/useExplorer';
import { HomeScreen } from './HomeScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = '/srv/share/files';
const mockHome: { host: Host; places: { key: string; kind: string; title: string; path: string }[]; pinned: { hostId: string; path: string }[] } = { host: {} as Host, places: [], pinned: [] };

// Boundaries only: icons, navigation, native modules, the computer's client and the screen's child views.
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('expo-router', () => ({ useFocusEffect: () => {}, useRouter: () => ({ push: jest.fn(), navigate: jest.fn() }) }));
jest.mock('../../core/native', () => ({ eventStreamNative: {} }));
jest.mock('../../services', () => {
  const { ListingCache, MemoryListingBackend } = jest.requireActual('../../core/storage/listingCache');
  return { clientForHost: async () => ({ list: async (path: string) => ({ path, entries: [] }) }), listingCache: new ListingCache(new MemoryListingBackend()) };
});
jest.mock('../../state/settings', () => ({ useSettings: (pick: (s: unknown) => unknown) => pick({ state: { app: { lowDiskThresholdBytes: 0 } } }) }));
jest.mock('../../state/collections', () => ({ useCollections: (pick: (s: unknown) => unknown) => pick({ favorites: mockHome.pinned, removeFavorite: jest.fn() }) }));
jest.mock('../../design/components', () => {
  const { createElement: el } = jest.requireActual('react');
  return {
    Row: (p: { title: string; onPress?: () => void }) => el('Row', { accessibilityLabel: p.title, onPress: p.onPress }),
    DuoIcon: () => null,
    Emoji: () => null,
    ErrorRetry: () => null,
    Loading: () => null,
    Pressable: () => null,
    SectionLabel: () => null,
    Text: () => null,
    useToast: () => ({}),
  };
});
jest.mock('../../design/components/LumenBits', () => ({ TopBar: () => null }));
jest.mock('../explorer/EntryIcon', () => ({ EntryLeading: () => null, isImageEntry: () => false, useIconChipBg: () => undefined }));
jest.mock('../explorer/Thumbnail', () => ({ Thumbnail: () => null }));
jest.mock('../preview/session', () => ({ usePreviewSession: { getState: () => ({ open: jest.fn() }) } }));
jest.mock('../update/UpdateBanner', () => ({ UpdateBanner: () => null }));
jest.mock('./ComputerMenu', () => ({ ComputerMenu: () => null }));
jest.mock('./ComputerStateView', () => ({ ComputerStateView: () => null }));
jest.mock('./EmptyPairPrompt', () => ({ EmptyPairPrompt: () => null, PAIR_ROUTE: '/pair' }));
jest.mock('./ComputerSwitcherSheet', () => ({ ComputerSwitcherSheet: () => null }));
jest.mock('./Nameplate', () => ({ Nameplate: () => null }));
jest.mock('./TransferStrip', () => ({ TransferStrip: () => null }));
jest.mock('./useKeptFiles', () => ({ useKeptFiles: () => [] }));
jest.mock('./useHostStatus', () => ({
  useHostStatus: () => ({ online: true, checking: false, rechecking: false, checkedAt: new Date(), health: null, untrusted: false, refused: false, activeAddress: null, lastSeen: null, drives: null, refresh: () => {} }),
}));
jest.mock('./useIsHostOwner', () => ({ useIsHostOwner: () => false }));
jest.mock('./usePlaces', () => ({ usePlaces: () => mockHome.places }));
jest.mock('./useTransfers', () => ({ useTransfers: () => [] }));
jest.mock('./homeLogic', () => ({ ...jest.requireActual('./homeLogic'), recentRows: () => [], withoutHidden: () => [] }));
jest.mock('./useWorkspaces', () => ({
  useWorkspaces: () => ({ hosts: [mockHome.host], selected: mockHome.host, error: null, reload: () => {} }),
  activateHost: () => {},
  useWaking: () => false,
  wakeHost: () => {},
}));

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
let seq = 0;
let root: ReactTestRenderer | null = null;

/** Leaves the Files tab's explorer for ROOT one folder down, as after browsing into Docs. */
async function browseIntoDocs() {
  const ex = explorerFor(mockHome.host, ROOT);
  await act(() => ex.load());
  await act(async () => ex.navigate(`${ROOT}/Docs`));
  await settle();
  return ex;
}

/** Renders Home and taps the row with this title. */
async function tapRow(title: string) {
  await act(async () => {
    root = create(createElement(HomeScreen));
  });
  await settle();
  await act(async () => root!.root.find((n) => String(n.type) === 'Row' && n.props.accessibilityLabel === title).props.onPress());
  await settle();
}

beforeEach(() => {
  mockHome.host = { id: `home-${++seq}`, label: 'Studio PC', address: '192.168.1.20:8765' } as Host;
  mockHome.places = [];
  mockHome.pinned = [];
  useActiveHost.getState().setActive(null);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
});

describe('Home opens the place it names, not the folder left open before', () => {
  it('a shared folder row lands on that folder', async () => {
    mockHome.places = [{ key: ROOT, kind: 'folder', title: 'files', path: ROOT }];
    const ex = await browseIntoDocs();
    await tapRow('files');
    expect(useActiveHost.getState().active?.rootPath).toBe(ROOT);
    expect(currentPath(ex.getState())).toBe(ROOT);
  });

  it('the fallback Files row, which names no folder yet, also starts at the top', async () => {
    const ex = await browseIntoDocs();
    await tapRow('Files');
    expect(currentPath(ex.getState())).toBe(ROOT);
  });

  it('leaves another computer where it was', async () => {
    const other = { id: 'other', label: 'Other PC', address: '192.168.1.30:8765' } as Host;
    const kept = explorerFor(other, ROOT);
    await act(async () => kept.navigate(`${ROOT}/Music`));
    mockHome.places = [{ key: ROOT, kind: 'folder', title: 'files', path: ROOT }];
    await tapRow('files');
    expect(currentPath(kept.getState())).toBe(`${ROOT}/Music`);
  });
});
