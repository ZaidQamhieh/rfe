import { act } from 'react';
import { create, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';

import { t } from '../../i18n';
import PhotoBackup from './photo-backup';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockConfirm = jest.fn();
const mockReset = jest.fn();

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
    useToast: () => ({ info: jest.fn(), error: jest.fn(), success: jest.fn() }),
  };
});
jest.mock('../../features/hosts/useHosts', () => ({ useHosts: () => [{ id: 'h1', label: 'Desk' }] }));
jest.mock('../../features/photoBackup/useComputerReached', () => ({ useComputerReached: () => true }));
jest.mock('../../features/photoBackup/photoBackupService', () => ({
  requestPhotoAccess: jest.fn(),
  runPhotoBackup: jest.fn(),
  countedUploadIds: () => [],
  resumeBackup: jest.fn(),
  pauseBackup: jest.fn(),
  resetPhotoBackupRecord: (...a: unknown[]) => mockReset(...a),
  photoBackupStore: {
    load: async () => ({ ...jest.requireActual('../../features/photoBackup/photoBackupLogic').DEFAULT_PREFS, enabled: true, hostId: 'h1' }),
    save: jest.fn(),
    doneCountFor: async () => 3,
  },
}));

async function mount(): Promise<ReactTestRenderer> {
  let r: ReactTestRenderer | undefined;
  await act(async () => {
    r = create(<PhotoBackup />);
  });
  return r as ReactTestRenderer;
}

function resetControl(r: ReactTestRenderer): ReactTestInstance {
  return r.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityLabel === t('resetBackupRecord'))[0];
}

beforeEach(() => {
  mockConfirm.mockReset();
  mockReset.mockReset();
});

describe('photo backup: reset backup record', () => {
  it('is a destructive menu item, apart from the primary button', async () => {
    const control = resetControl(await mount());
    expect(control.type).toBe('MenuItem');
    expect(control.props.destructive).toBe(true);
  });

  it('does not reset until the person confirms', async () => {
    mockConfirm.mockResolvedValue(false);
    const control = resetControl(await mount());
    await act(async () => {
      control.props.onPress();
    });
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(mockConfirm.mock.calls[0][0]).toMatchObject({ title: t('resetBackupConfirmTitle'), destructive: true });
    expect(mockReset).not.toHaveBeenCalled();
  });

  it('resets once the person confirms', async () => {
    mockConfirm.mockResolvedValue(true);
    mockReset.mockResolvedValue(undefined);
    const control = resetControl(await mount());
    await act(async () => {
      control.props.onPress();
    });
    expect(mockReset).toHaveBeenCalledTimes(1);
  });
});
