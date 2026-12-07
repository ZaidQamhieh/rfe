import { createElement, type ReactElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import Trash from '../../app/trash';
import TrustRoute from '../../app/host/[id]/trust';
import type { Host } from '../../core/models/host';
import { AboutComputerScreen } from './AboutComputerScreen';
import { computerActions } from './computerMenuLogic';
import { Nameplate } from './Nameplate';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PIN = 'ab'.repeat(32);
// A fake computer: down, up, or answering with a certificate other than the pinned one.
const mockPc: { state: 'down' | 'up' | 'mismatch' } = { state: 'down' };
const mockHost: { current: Host } = { current: {} as Host };
const mockConfirm = jest.fn(async (_o: { description: string }) => false);

// Boundaries only: icons, navigation, native modules, the computer's client, device storage and the design building blocks.
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ id: mockHost.current.id }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), dismissTo: jest.fn() }),
  useFocusEffect: (fn: () => void) => jest.requireActual('react').useEffect(fn, [fn]),
}));
jest.mock('../../core/native', () => ({ widgetSet: jest.fn(async () => {}), sendWakeOnLan: jest.fn(async () => true) }));
jest.mock('../../state/activeHost', () => ({ useActiveHost: (pick: (s: unknown) => unknown) => pick({ active: { host: mockHost.current } }) }));
jest.mock('./useHostById', () => ({ useHostById: () => mockHost.current }));
jest.mock('./LumenRows', () => ({ MethodRow: () => null, MetaPill: () => null, PermissionRow: () => null, StackTopBar: () => null }));
jest.mock('./HostGone', () => ({ HostGone: () => null }));
jest.mock('../explorer/useExplorer', () => ({ explorerFor: () => ({ refresh: async () => {} }) }));
jest.mock('../explorer/FolderStates', () => {
  const { createElement: el } = jest.requireActual('react');
  return { StatusBlock: (p: { title: string; hint?: string }) => el('Text', null, p.title, p.hint) };
});
jest.mock('../settings/parts', () => {
  const { createElement: el } = jest.requireActual('react');
  return {
    NavRow: (p: { title: string; subtitle?: string }) => el('Text', null, `${p.title}: ${p.subtitle}`),
    SettingsSection: ({ children }: { children?: unknown }) => el('View', null, children),
  };
});
jest.mock('../pairing/GettingInViews', () => {
  const { createElement: el } = jest.requireActual('react');
  return {
    GettingInBar: () => null,
    TechnicalDetails: () => null,
    IdentityChangedView: (p: { onForget: () => void }) => el('Button', { accessibilityLabel: 'forget', onPress: p.onForget }),
  };
});
jest.mock('../../design/components/Menu', () => ({ menuBoxShadow: () => undefined }));
jest.mock('../../design/components', () => {
  const { createElement: el } = jest.requireActual('react');
  const box = (name: string) => ({ children, ...p }: { children?: unknown }) => el(name, p, children);
  return {
    Button: (p: { label: string }) => el('Button', { ...p, accessibilityLabel: p.label }, p.label),
    Disclosure: box('Disclosure'),
    DuoIcon: () => null,
    Emoji: () => null,
    ErrorRetry: ({ message }: { message: string }) => el('Text', null, message),
    GroupedCard: box('View'),
    IconTile: () => null,
    Loading: () => el('Text', null, 'loading'),
    OfflineBanner: ({ text }: { text: string }) => el('Text', null, text),
    PageHead: () => null,
    Row: ({ title }: { title: string }) => el('Text', null, title),
    CardRow: box('View'),
    Group: box('View'),
    Pressable: box('View'),
    StatePage: ({ title, line, children }: { title: string; line?: string; children?: unknown }) => el('View', null, el('Text', null, title, line), children),
    SectionLabel: () => null,
    AppBarIconButton: () => null,
    RingHero: ({ title, line }: { title: string; line?: string }) => el('Text', null, title, line),
    StatePill: () => null,
    Text: box('Text'),
    useDialogs: () => ({ confirm: mockConfirm, choose: async () => null }),
    useToast: () => ({ info: jest.fn(), error: jest.fn(), success: jest.fn() }),
  };
});
jest.mock('../../services', () => {
  const answer = <T,>(value: () => T) =>
    new Promise<T>((resolve, reject) =>
      setTimeout(() => {
        if (mockPc.state === 'up') resolve(value());
        else if (mockPc.state === 'mismatch') reject(new (jest.requireActual('../../core/api/pin').CertPinMismatch)());
        else reject(Object.assign(new Error('timed out'), { code: 'connection_error' }));
      }, 50),
    );
  return {
    keyValue: {},
    ensureLegacyImport: async () => {},
    hostStore: {
      getPin: async () => 'ab'.repeat(32),
      listHosts: async () => [mockHost.current],
      getLastSeen: async () => null,
      setLastSeen: async () => {},
      getRefused: async () => false,
      setRefused: async () => {},
      patchHost: async () => false,
      removeHost: async () => {},
    },
    clientForHost: async () => ({
      activeAddress: '192.168.1.20:8765',
      health: () => answer(() => ({ name: 'pc', readOnly: false })),
      drives: () => answer(() => []),
      status: () => answer(() => ({})),
      listDevices: () => answer(() => []),
      listTrash: () => answer(() => [{ id: 't1', name: 'old-report.txt', isDir: false }]),
    }),
  };
});

/** Long enough for several reachability checks. */
const SETTLE_MS = 60_000;
const advance = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
let seq = 0;
let mounted: ReactTestRenderer | undefined;

/** Shows an element and lets the checks of the computer settle. */
async function open(el: ReactElement) {
  await act(async () => {
    mounted = create(el);
  });
  await advance(SETTLE_MS);
}

/** All rendered text, one line per text element. */
function shown(): string {
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (typeof n === 'string') out.push(n);
    else if (Array.isArray(n)) n.forEach(walk);
    else if (n && typeof n === 'object') walk((n as { children?: unknown }).children);
  };
  walk(mounted!.toJSON());
  return out.join('\n');
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockPc.state = 'down';
  mockHost.current = { id: `off-${++seq}`, label: 'Studio PC', address: '192.168.1.20:8765' } as Host;
});
afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = undefined;
  jest.useRealTimers();
});

describe('computer screens while the computer is offline', () => {
  it('Identity and trust says the identity is pinned and shows no fingerprint', async () => {
    await open(createElement(TrustRoute));
    expect(shown()).toContain('Offline');
    expect(shown()).toContain('Identity pinned at pairing');
    expect(shown()).not.toContain(PIN);
  });

  it('About labels the rows that need the computer, only while it is offline', async () => {
    await open(createElement(AboutComputerScreen, { host: mockHost.current }));
    expect(shown()).toContain('Computer settings: Computer offline · shows last known values');
    expect(shown()).toContain('Identity and trust: Computer offline · shows what was saved');
    expect(shown()).toContain('Connection: How this phone reaches it');
    mockPc.state = 'up';
    await advance(SETTLE_MS);
    expect(shown()).not.toContain('Computer offline');
  });

  it('Trash says the computer is offline and loads by itself when it returns', async () => {
    await open(createElement(Trash));
    expect(shown()).toContain('Studio PC is offline');
    mockPc.state = 'up';
    await advance(SETTLE_MS);
    expect(shown()).toContain('old-report.txt');
    expect(shown()).not.toContain('is offline');
  });

  it('a loaded Trash keeps its items and says when the computer goes offline', async () => {
    mockPc.state = 'up';
    await open(createElement(Trash));
    mockPc.state = 'down';
    await advance(SETTLE_MS);
    expect(shown()).toContain('Offline · last seen');
  });

  it('the Forget confirmation says adding the computer again needs it to be on', async () => {
    mockPc.state = 'mismatch';
    await open(createElement(TrustRoute));
    await act(async () => mounted!.root.findByProps({ accessibilityLabel: 'forget' }).props.onPress());
    expect(mockConfirm.mock.calls[0]![0].description).toBe('Remove “Studio PC”? Re-adding needs it on');
  });

  it('the greyed-out computer action says why', async () => {
    await open(createElement(Nameplate, { name: 'Studio PC', picture: 'desktop_computer', off: true, lamp: 'off', phrase: '', onMore: () => {}, actions: computerActions(false, true) }));
    const apps = mounted!.root.findAll((n) => n.props.accessibilityState?.disabled === true)[0]!;
    expect(apps.props.accessibilityLabel).toBe('Apps, Computer offline');
  });

  it('gives no offline reason for an entry greyed out while the computer is still being checked', () => {
    expect(computerActions(false, false).find((e) => e.key === 'apps')).not.toHaveProperty('reason', expect.any(String));
  });
});
