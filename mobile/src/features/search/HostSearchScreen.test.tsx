import { act } from 'react';
import { FlatList } from 'react-native';
import { create } from 'react-test-renderer';
import { createStore } from 'zustand/vanilla';

import { HostSearchScreen } from './HostSearchScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The screen's result list is under test, not its collaborators: stub them so a hit is on screen.
jest.mock('expo-router', () => ({ useRouter: () => ({ dismissTo: jest.fn(), replace: jest.fn(), push: jest.fn(), back: jest.fn() }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('lucide-react-native', () => ({ Bookmark: 'Bookmark', ChevronDown: 'ChevronDown', History: 'History', X: 'X' }));
jest.mock('../../design/components', () => {
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  const plain = (name: string) => {
    const Plain = (p: { children?: unknown }) => createElement(name, p as object, p.children as never);
    Plain.displayName = name;
    return Plain;
  };
  return {
    Button: plain('Button'), DuoIcon: plain('DuoIcon'), Emoji: plain('Emoji'), ErrorRetry: plain('ErrorRetry'), Pressable: plain('Pressable'),
    CardRow: plain('CardRow'), Row: plain('Row'), Text: plain('Text'), useDialogs: () => ({ prompt: jest.fn() }),
  };
});
jest.mock('../../design/lumen', () => ({ LumenType: { sectionLabel: {} } }));
jest.mock('../../design/theme', () => ({ useScheme: () => new Proxy({}, { get: () => '#000000' }) }));
jest.mock('../../design/tokens', () => ({ Spacing: new Proxy({}, { get: () => 4 }), Radii: new Proxy({}, { get: () => 4 }) }));
jest.mock('../../services', () => ({ clientForHost: () => Promise.reject(new Error('offline')) }));
jest.mock('../../state/collections', () => ({ useCollections: Object.assign((sel: (s: unknown) => unknown) => sel({ recordSearch: jest.fn(), recent: [], saved: [] }), { getState: () => ({}) }) }));
jest.mock('../../state/settings', () => ({ useResolvedVisibility: () => ({ hiddenExtensions: new Set<string>(), hiddenNames: new Set<string>() }) }));
jest.mock('../../state/activeHost', () => ({ useActiveHost: Object.assign((sel: (s: unknown) => unknown) => sel({ active: null }), { getState: () => ({ setActive: jest.fn() }) }) }));
jest.mock('../explorer/reveal', () => ({ openSearchResult: jest.fn() }));
jest.mock('../hosts/ComputerSwitcherSheet', () => ({ ComputerSwitcherSheet: () => null }));
jest.mock('../hosts/useHostStatus', () => ({ useHostStatus: () => ({ online: true, checking: false }) }));
jest.mock('../hosts/useWorkspaces', () => ({ useWorkspaces: () => ({ hosts: [], health: {} }) }));
jest.mock('./SearchFold', () => ({ SearchFold: () => null, FoldLink: () => null }));
jest.mock('./SearchParts', () => ({
  GlobIndicator: () => null, NoResults: () => null, ResultRow: () => null, ResultSkeleton: () => null, ScopeChips: () => null,
  SearchBarRow: () => null, SectionHeading: () => null, TruncationBanner: () => null,
}));
jest.mock('./searchController', () => {
  const { createStore: mk } = jest.requireActual<typeof import('zustand/vanilla')>('zustand/vanilla');
  return {
    createSearchController: () =>
      Object.assign(mk(() => ({ query: 'soak', loading: false, error: null, truncated: false, timeBudgetHit: false, raw: [{ path: '/d/soak.bin', name: 'soak.bin', isDir: false, size: 1, modified: '2026-11-22T00:00:00Z' }] })), { run: jest.fn() }),
  };
});
void createStore;

const host = { id: 'h1', label: 'pc' } as never;

describe('HostSearchScreen results', () => {
  it('opens a hit on the first tap while the keyboard is up', async () => {
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<HostSearchScreen host={host} currentPath="/" />);
    });
    const list = tree.root.findByType(FlatList);
    // "handled": a tap on a row reaches the row instead of only dismissing the keyboard.
    expect(list.props.keyboardShouldPersistTaps).toBe('handled');
  });
});
