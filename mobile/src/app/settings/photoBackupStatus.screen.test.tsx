import { act } from 'react';
import { Linking } from 'react-native';
import { create, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';

import { t } from '../../i18n';
import { DEFAULT_PREFS } from '../../features/photoBackup/photoBackupLogic';
import type { BackupResult } from '../../features/photoBackup/photoBackupService';
import PhotoBackup from './photo-backup';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockPrefs = { enabled: true, hostId: 'h1' as string | null };
const mockRun = jest.fn();
const mockAccess = jest.fn();
const mockConfirm = jest.fn();
let mockBackedUp = 0;
let mockReached = true;
const mockToast = { info: jest.fn(), error: jest.fn(), success: jest.fn() };

// Boundaries only: icons, navigation, native modules, the backup service, and the design building blocks.
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('expo-router', () => {
  const { createElement, Fragment, useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: jest.fn() }),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
    // Draws the header's right slot so its menu can be reached.
    Stack: { Screen: ({ options }: { options: { headerRight?: () => unknown } }) => createElement(Fragment, null, options.headerRight?.() as never) },
  };
});
jest.mock('../../core/native', () => ({ transfers: { subscribe: () => () => undefined, list: async () => [] } }));
jest.mock('../../features/photoBackup/useBackupHostStates', () => ({ useBackupHostStates: () => null }));
jest.mock('../../features/photoBackup/PauseSheet', () => ({ PauseSheet: () => null }));
jest.mock('../../features/photoBackup/parts', () => {
  const { createElement } = jest.requireActual('react');
  const box = (name: string) => ({ children }: { children?: unknown }) => createElement(name, null, children);
  return {
    BackupPage: box('Page'),
    Primary: box('Primary'),
    Hero: ({ heading, line, children }: { heading: string; line?: string; children?: unknown }) => createElement('Hero', { accessibilityLabel: heading, line }, children),
    LinkRow: ({ title, subtitle }: { title: string; subtitle?: string }) => createElement('LinkRow', { accessibilityLabel: title, subtitle }),
  };
});
jest.mock('../../design/components', () => {
  const { createElement } = jest.requireActual('react');
  const box = (name: string) => ({ children }: { children?: unknown }) => createElement(name, null, children);
  return {
    Button: (p: { label: string }) => createElement('Button', { accessibilityLabel: p.label, ...p }),
    Emoji: () => null,
    Group: box('Group'),
    Menu: ({ items }: { items: { label: string; destructive?: boolean; onPress: () => void }[] }) =>
      createElement('Menu', null, ...items.map((i) => createElement('MenuItem', { key: i.label, accessibilityLabel: i.label, destructive: i.destructive, onPress: i.onPress }))),
    Pressable: box('Pressable'),
    Ring: box('Ring'),
    Text: box('Text'),
    useDialogs: () => ({ confirm: mockConfirm, prompt: jest.fn() }),
    useToast: () => mockToast,
  };
});
jest.mock('../../features/hosts/useHosts', () => ({ useHosts: () => [{ id: 'h1', label: 'Desk' }] }));
jest.mock('../../features/photoBackup/useComputerReached', () => ({ useComputerReached: () => mockReached }));
jest.mock('../../features/photoBackup/photoBackupService', () => ({
  requestPhotoAccess: (...a: unknown[]) => mockAccess(...a),
  runPhotoBackup: (...a: unknown[]) => mockRun(...a),
  countedUploadIds: () => [],
  resumeBackup: jest.fn(),
  pauseBackup: jest.fn(),
  resetPhotoBackupRecord: jest.fn(),
  photoBackupStore: {
    load: async () => ({ ...jest.requireActual('../../features/photoBackup/photoBackupLogic').DEFAULT_PREFS, ...mockPrefs }),
    save: jest.fn(),
    doneCountFor: async () => mockBackedUp,
  },
}));

async function mount(): Promise<ReactTestRenderer> {
  let r: ReactTestRenderer | undefined;
  await act(async () => {
    r = create(<PhotoBackup />);
  });
  return r as ReactTestRenderer;
}

const byLabel = (r: ReactTestRenderer, type: string, label: string): ReactTestInstance[] =>
  r.root.findAll((n) => n.type === type && n.props.accessibilityLabel === label);

async function tap(r: ReactTestRenderer, label: string) {
  await act(async () => {
    byLabel(r, 'Button', label)[0].props.onPress();
  });
}

/** Taps Back up now and lets the run's result settle. */
async function backUpNow(r: ReactTestRenderer, result: BackupResult) {
  mockRun.mockResolvedValue(result);
  await tap(r, t('backUpNow'));
}

beforeEach(() => {
  mockPrefs.enabled = true;
  mockPrefs.hostId = 'h1';
  mockBackedUp = 0;
  mockReached = true;
  mockRun.mockReset();
  mockAccess.mockReset();
  mockConfirm.mockReset();
  Object.values(mockToast).forEach((f) => f.mockReset());
});

describe('photo backup: the hero', () => {
  it('not set up: offers set-up and no cards', async () => {
    mockPrefs.hostId = null;
    const r = await mount();
    expect(byLabel(r, 'Hero', t('pbNotSetUp'))).toHaveLength(1);
    expect(byLabel(r, 'Button', t('photoBackupSetupButton'))).toHaveLength(1);
    expect(byLabel(r, 'LinkRow', t('backUpTo'))).toHaveLength(0);
  });

  it('off: says so and the one button turns it on', async () => {
    mockPrefs.enabled = false;
    const r = await mount();
    expect(byLabel(r, 'Hero', t('pbOffTitle'))).toHaveLength(1);
    expect(byLabel(r, 'Button', t('backUpNow'))).toHaveLength(0);
    expect(byLabel(r, 'Button', t('pbTurnOn'))).toHaveLength(1);
  });

  it('on and idle with nothing backed up: says On and where new photos go', async () => {
    const r = await mount();
    expect(byLabel(r, 'Hero', t('backupStatusOn'))[0].props.line).toBe(t('backupStatusOnDetail', { computer: 'Desk' }));
  });

  it('on but the computer has not been reached: says it waits for the computer', async () => {
    mockReached = false;
    const r = await mount();
    expect(byLabel(r, 'Hero', t('backupWaitingComputer'))).toHaveLength(1);
  });

  it('running: shows the count and offers Pause', async () => {
    const r = await mount();
    await backUpNow(r, { kind: 'enqueued', count: 3 });
    expect(byLabel(r, 'Hero', t('backingUpPhotos', { count: 3 }))[0].props.line).toBeUndefined();
    expect(byLabel(r, 'Button', t('pbPause'))).toHaveLength(1);
  });

  it('waiting for Wi-Fi: asks before copying on mobile data, and copies once only when agreed', async () => {
    mockConfirm.mockResolvedValue(false);
    const r = await mount();
    await backUpNow(r, { kind: 'skipped', reason: 'wifi' });
    expect(mockConfirm.mock.calls[0][0]).toMatchObject({ title: t('pbCantStartTitle'), confirmLabel: t('pbCopyMobileOnce') });
    expect(mockRun).toHaveBeenCalledTimes(1);
    mockConfirm.mockResolvedValue(true);
    mockRun.mockResolvedValueOnce({ kind: 'skipped', reason: 'wifi' }).mockResolvedValueOnce({ kind: 'upToDate' });
    await tap(r, t('backUpNow'));
    expect(mockRun).toHaveBeenLastCalledWith({ once: 'wifi' });
  });

  it('error: names the computer and offers Try again, which runs the backup again', async () => {
    const r = await mount();
    await backUpNow(r, { kind: 'skipped', reason: 'unreachable', host: 'Desk' });
    expect(byLabel(r, 'Hero', t('backupStatusUnreachable', { computer: 'Desk' }))).toHaveLength(1);
    mockRun.mockClear();
    mockRun.mockResolvedValue({ kind: 'upToDate' });
    await tap(r, t('tryAgainButton'));
    expect(mockRun).toHaveBeenCalledTimes(1);
  });

  it('permission denied: shows photo access off with an Open settings action', async () => {
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    const r = await mount();
    await backUpNow(r, { kind: 'permissionDenied' });
    expect(byLabel(r, 'Hero', t('backupStatusPhotoAccessOff'))[0].props.line).toBe(t('backupStatusPhotoAccessDetail'));
    await tap(r, t('openSettingsButton'));
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it('permission denied when turning backup on: stays off and shows the same state', async () => {
    mockPrefs.enabled = false;
    mockAccess.mockResolvedValue(false);
    const r = await mount();
    await tap(r, t('pbTurnOn'));
    expect(byLabel(r, 'Hero', t('backupStatusPhotoAccessOff'))).toHaveLength(1);
    expect(mockToast.error).toHaveBeenCalledWith(t('backupStatusPhotoAccessOff'));
  });

  it('empty count reads "No photos backed up yet", not "0 photos"', async () => {
    const r = await mount();
    expect(byLabel(r, 'LinkRow', t('pbHistory'))[0].props.subtitle).toBe(t('noPhotosBackedUp'));
  });

  it('a non-empty count keeps the plural line', async () => {
    mockBackedUp = 7;
    const r = await mount();
    expect(byLabel(r, 'LinkRow', t('pbHistory'))[0].props.subtitle).toBe(t('photosBackedUp', { count: 7 }));
  });

  it('defaults to a monthly folder layout', () => {
    expect(DEFAULT_PREFS.layout).toBe('month');
  });
});
