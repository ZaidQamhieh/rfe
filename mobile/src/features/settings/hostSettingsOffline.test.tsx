import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { ERR_CERT_PIN_MISMATCH, ERR_CONNECTION } from '../../core/api/agentClient';
import type { Host } from '../../core/models/host';
import { t } from '../../i18n';
import { hostStore } from '../../services';
import { HostSettingsScreen } from './HostSettingsScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PIN = 'ab'.repeat(32);
// A fake computer: while down, every request fails after a short wait.
const mockPc = { up: true, name: 'Workshop' };
const mockPrompt = jest.fn();
const mockToast = { info: jest.fn(), error: jest.fn(), success: jest.fn() };
/** What the network under the pinned agent client does with a route probe's request. */
const mockRequest = jest.fn();

// Boundaries only: icons, navigation, native modules, the computer's client, device storage and the design building blocks.
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: jest.fn(), dismissAll: jest.fn() }),
  useFocusEffect: (fn: () => void) => jest.requireActual('react').useEffect(fn, [fn]),
}));
jest.mock('../../core/native', () => ({
  widgetSet: jest.fn(async () => {}),
  nativeTransport: { request: (a: { url: string }) => mockRequest(a) },
}));
jest.mock('../../state/activeHost', () => ({ useActiveHost: { getState: () => ({ clearActiveIfHost: () => {} }) } }));
jest.mock('../../state/settings', () => ({
  useResolvedVisibility: () => ({}),
  useSettings: (pick: (s: unknown) => unknown) => pick({ state: { overrides: {} }, setOverrides: async () => {} }),
}));
jest.mock('../hosts/useWorkspaces', () => ({ useWaking: () => false, wakeHost: async () => 'online' }));
jest.mock('../hosts/ConnectionDiagnosticsSheet', () => ({ ConnectionDiagnosticsSheet: () => null }));
jest.mock('./VisibilityEditor', () => ({ VisibilityEditor: () => null }));
jest.mock('../../design/components', () => {
  const { createElement: el } = jest.requireActual('react');
  const box = (name: string) => ({ children, ...p }: { children?: unknown }) => el(name, p, children);
  return {
    Button: (p: { label: string }) => el('Button', { ...p, accessibilityLabel: p.label }),
    Disclosure: box('Disclosure'),
    DuoIcon: () => null,
    Emoji: () => null,
    GroupedCard: box('GroupedCard'),
    Ring: box('Ring'),
    MockupSwitch: () => null,
    OfflineBanner: ({ text }: { text: string }) => el('Text', null, text),
    ErrorRetry: ({ message }: { message: string }) => el('Text', null, message),
    Pressable: box('Pressable'),
    Text: box('Text'),
    useDialogs: () => ({ prompt: mockPrompt, confirm: async () => true, choose: async () => null }),
    useToast: () => mockToast,
  };
});
jest.mock('../../services', () => {
  const { HostStore, MemoryKeyValueStore } = jest.requireActual('../../core/storage/hostStore');
  const secrets = new Map<string, string>();
  const store = new HostStore(new MemoryKeyValueStore(), {
    read: async (k: string) => secrets.get(k) ?? null,
    write: async (k: string, v: string) => void secrets.set(k, v),
    delete: async (k: string) => void secrets.delete(k),
  });
  const answer = <T,>(value: () => T) =>
    new Promise<T>((resolve, reject) => setTimeout(() => (mockPc.up ? resolve(value()) : reject(new Error('timed out'))), 50));
  return {
    hostStore: store,
    clientForHost: async () => ({
      activeAddress: '192.168.1.20:8765',
      health: () => answer(() => ({ name: mockPc.name })),
      status: () =>
        answer(() => ({ agentName: mockPc.name, roots: ['/srv/shared'], readOnly: false, allowSharing: true, isAdmin: true, isAdminKnown: true, photoBackupRoot: '', photoBackupConfigured: false, effectiveScope: 'global', accessDenied: false })),
      listDevices: () => answer(() => [{ id: 'this-phone', current: true }]),
      drives: () => answer(() => []),
      getBandwidth: () => answer(() => ({ maxUploadBytesPerSec: 0, maxDownloadBytesPerSec: 0 })),
    }),
  };
});

const advance = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
let seq = 0;
let host: Host;
let mounted: ReactTestRenderer | undefined;

/** Shows the settings screen and lets its first requests settle. */
async function open() {
  await act(async () => {
    mounted = create(createElement(HostSettingsScreen, { host }));
  });
  await advance(7000);
  // The controls live inside the card rows: open them all.
  for (const row of mounted!.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityState?.expanded === false)) {
    await act(async () => row.props.onPress());
  }
  return mounted!;
}
async function close() {
  await act(async () => mounted?.unmount());
  mounted = undefined;
}

const allText = (r: ReactTestRenderer) => r.root.findAllByType('Text' as never).flatMap((n) => [n.props.children].flat()).join('\n');
const control = (r: ReactTestRenderer, label: string): ReactTestInstance =>
  r.root.find((n) => typeof n.type === 'string' && String(n.props.accessibilityLabel ?? '').startsWith(label));
const usable = (n: ReactTestInstance) => !n.props.disabled && typeof n.props.onPress === 'function';
/** The controls whose effect happens on the computer. */
const computerControls = () => [t('agentNameLabel'), t('readOnlyMode'), t('enableShareLinks'), t('bandwidthUploadLimit'), t('bandwidthDownloadLimit')];

beforeEach(async () => {
  jest.useFakeTimers();
  Object.assign(mockPc, { up: true, name: 'Workshop' });
  mockPrompt.mockReset();
  mockRequest.mockReset();
  Object.values(mockToast).forEach((f) => f.mockReset());
  host = { id: `settings-${++seq}`, label: 'Studio PC', address: '192.168.1.20:8765' } as Host;
  await hostStore.addHost(host);
});
afterEach(async () => {
  await close();
  await advance(20_000);
  jest.useRealTimers();
});

describe('settings of a computer that is offline', () => {
  it('shows the last known values, disables what needs the computer and keeps phone-side controls (rfe-pksk.1)', async () => {
    await open();
    await close();
    mockPc.up = false;
    const r = await open();
    expect(allText(r)).toContain('Workshop');
    expect(r.root.findAll((n) => n.type === ('Text' as never) && n.props.children === '/srv/shared')).toHaveLength(1);
    expect(allText(r)).toContain(t('offlineReason'));
    for (const label of computerControls()) expect([label, usable(control(r, label))]).toEqual([label, false]);
    for (const label of [t('connectionDiagnosticsTitle'), t('overrideForDevice'), t('editInternetRouteTitle'), t('revokeAccessButton'), t('forgetThisDeviceButton')]) {
      expect([label, usable(control(r, label))]).toEqual([label, true]);
    }
    await act(async () => control(r, t('forgetThisDeviceButton')).props.onPress());
    expect(await hostStore.getSettingsSnapshot(host.id)).toBeNull();
  });

  it('offers forget, and says why the rest is missing, when nothing was ever loaded (rfe-pksk.1)', async () => {
    mockPc.up = false;
    const r = await open();
    expect(allText(r)).toContain(t('settingsNeverLoaded'));
    expect(control(r, t('revokeAccessButton')).props.disabled).toBe(true);
    expect(allText(r)).toContain(t('offlineReason'));
    await act(async () => control(r, t('forgetThisDeviceButton')).props.onPress());
    expect((await hostStore.listHosts()).map((h) => h.id)).not.toContain(host.id);
  });

  it('lets a Direct HTTPS address be set up (rfe-pksk.2)', async () => {
    mockPc.up = false;
    const r = await open();
    mockPrompt.mockResolvedValue('pc.example.com');
    await act(async () => control(r, t('editInternetRouteTitle')).props.onPress());
    expect((await hostStore.listHosts()).find((h) => h.id === host.id)?.internetAddress).toBe('pc.example.com');
    expect(allText(r)).toContain('pc.example.com');
  });

  it('accepts a pasted https:// address with a trailing slash and saves the bare name (rfe-pksk.37)', async () => {
    const r = await open();
    mockPrompt.mockImplementation(async (o: { validate: (v: string) => string | null }) => {
      for (const v of ['https://pc.example.com', 'HTTPS://pc.example.com:8443/', 'pc.example.com/']) expect([v, o.validate(v)]).toEqual([v, null]);
      for (const v of ['http://pc.example.com', 'https://pc.example.com/files', 'https://']) expect([v, o.validate(v)]).toEqual([v, t('internetRouteAddressInvalid')]);
      return 'HTTPS://pc.example.com:8443/';
    });
    await act(async () => control(r, t('editInternetRouteTitle')).props.onPress());
    expect((await hostStore.listHosts()).find((h) => h.id === host.id)?.internetAddress).toBe('pc.example.com:8443');
  });

  it.each([
    ['a name that does not resolve', 'Unable to resolve host "pc.example.com"', 'probeDnsHint'],
    ['no answer', 'failed to connect after 5000ms', 'probeReachabilityHint'],
  ] as const)('says the saved route could not be reached: %s (rfe-pksk.37)', async (_name, message, hint) => {
    await hostStore.commitPairing(host, { token: 'test-token', fingerprint: PIN });
    mockRequest.mockRejectedValue(Object.assign(new Error(message), { code: ERR_CONNECTION }));
    const r = await open();
    mockPrompt.mockResolvedValue('pc.example.com');
    await act(async () => control(r, t('editInternetRouteTitle')).props.onPress());
    await advance(100);
    expect(mockToast.error).toHaveBeenCalledWith(t('internetRouteUnreachable', { address: 'pc.example.com', reason: t(hint) }));
    expect(mockToast.success).not.toHaveBeenCalled();
    expect((await hostStore.listHosts()).find((h) => h.id === host.id)?.internetAddress).toBe('pc.example.com');
  });

  it('reports a certificate that does not match the pinned one (rfe-pksk.37)', async () => {
    await hostStore.commitPairing(host, { token: 'test-token', fingerprint: PIN });
    mockRequest.mockRejectedValue(Object.assign(new Error('pin'), { code: ERR_CERT_PIN_MISMATCH }));
    const r = await open();
    mockPrompt.mockResolvedValue('pc.example.com');
    await act(async () => control(r, t('editInternetRouteTitle')).props.onPress());
    await advance(100);
    expect(mockToast.error).toHaveBeenCalledWith(t('internetRouteUnreachable', { address: 'pc.example.com', reason: t('probePinMismatchHint') }));
  });

  it('says the saved route is reachable only after the route itself answered (rfe-pksk.37)', async () => {
    await hostStore.commitPairing(host, { token: 'test-token', fingerprint: PIN });
    mockRequest.mockResolvedValue({ status: 200, headers: {}, bodyText: JSON.stringify({ status: 'ok', roots: [] }) });
    const r = await open();
    mockPrompt.mockResolvedValue('pc.example.com');
    await act(async () => control(r, t('editInternetRouteTitle')).props.onPress());
    await advance(100);
    expect(mockRequest.mock.calls.map(([a]) => new URL(a.url).host)).toContain('pc.example.com');
    expect(mockToast.success).toHaveBeenCalledWith(t('internetRouteReachable', { address: 'pc.example.com' }));
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it('reloads by itself when the computer returns (rfe-pksk.20)', async () => {
    await open();
    await close();
    mockPc.up = false;
    const r = await open();
    Object.assign(mockPc, { up: true, name: 'Renamed meanwhile' });
    await advance(7000);
    expect(allText(r)).toContain('Renamed meanwhile');
    expect(allText(r)).not.toContain(t('offlineReason'));
    for (const label of computerControls()) expect([label, usable(control(r, label))]).toEqual([label, true]);
  });

  it('shows the error with the phone-side controls first, then loads once the computer returns (rfe-pksk.20)', async () => {
    mockPc.up = false;
    const r = await open();
    expect(usable(control(r, t('forgetThisDeviceButton')))).toBe(true);
    mockPc.up = true;
    await advance(7000);
    expect(allText(r)).toContain('Workshop');
  });
});
