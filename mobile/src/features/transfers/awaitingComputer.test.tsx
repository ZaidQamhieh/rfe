import { act, createElement, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import type { TransferRecord } from '../../core/native';
import { patchSnapshot, reachabilityStore } from '../../core/reachability';
import { TransfersScreen } from './TransfersScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockList = jest.fn();
let mockAttemptsLeft = false;
const mockCancel = jest.fn((_id: string) => Promise.resolve());
const mockResume = jest.fn((_id: string) => Promise.resolve());
const mockToastError = jest.fn();

jest.mock('lucide-react-native', () => ({}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: jest.fn() }),
  // The screen is in front for the whole test.
  useFocusEffect: (run: () => void) => jest.requireActual<typeof import('react')>('react').useEffect(run, [run]),
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
jest.mock('../../core/native', () => ({
  transfers: { list: () => mockList(), subscribe: () => () => {}, cancel: (id: string) => mockCancel(id), resume: (id: string) => mockResume(id) },
}));
jest.mock('../../services', () => ({ clientForHost: jest.fn(), hostStore: { listHosts: async () => [{ id: 'h1', label: 'PC', address: 'a' }] } }));
jest.mock('../../state/density', () => ({ useAppDensity: () => 'comfortable' }));
jest.mock('../../design/density', () => ({ rowDensity: () => ({}) }));
jest.mock('../../design/components/useReducedMotion', () => ({ useReducedMotion: () => true }));
jest.mock('../../design/components/Card', () => ({ CardRow: ({ children }: { children: ReactNode }) => children, Group: ({ children }: { children: ReactNode }) => children }));
jest.mock('../../design/theme', () => ({ useScheme: () => ({}) }));
jest.mock('../../design/components/ProgressBar', () => ({ ProgressBar: () => null }));
jest.mock('../../design/components/RetryButton', () => ({ RetryButton: ({ onRetry, ...p }: { onRetry: () => void }) => jest.requireActual('react').createElement('Button', { ...p, onPress: onRetry }) }));
jest.mock('../../design/components', () => {
  const react = jest.requireActual<typeof import('react')>('react');
  const host = (name: string) => (p: { children?: ReactNode }) => react.createElement(name, p, p.children);
  return {
    Text: host('Text'),
    Button: host('Button'),
    AppBarIconButton: host('IconButton'),
    DuoIcon: () => null,
    Ring: host('Ring'),
    Emoji: () => null,
    useDialogs: () => ({ choose: jest.fn() }),
    useToast: () => ({ info: jest.fn(), error: mockToastError, success: jest.fn() }),
  };
});
jest.mock('../explorer/entryEmoji', () => ({ emojiNameFor: () => 'file' }));
jest.mock('../preview/externalFiles', () => ({ externalMime: () => 'application/octet-stream' }));
jest.mock('./NameClashRow', () => ({ NameClashRow: () => null }));
jest.mock('./useAutoRetry', () => ({ hasAutoRetryLeft: () => mockAttemptsLeft, restartAutoRetry: jest.fn() }));

const failed: TransferRecord = { id: 'd1', hostId: 'h1', address: 'a', remotePath: '/dl/readme.md', destPath: '/p', state: 'FAILED', received: 0, total: 5, error: 'ERR_CONNECTION: timeout' };

let tree: ReactTestRenderer;
const nodes = (type: string) => tree.root.findAll((n) => (n.type as unknown) === type);
const screenText = () => nodes('Text').map((n) => [n.props.children].flat().join('')).join('\n');
const answer = (up: boolean) => act(async () => patchSnapshot('h1', { checking: false, checkedAt: new Date(), health: up ? ({} as never) : null }));
const show = async (r: TransferRecord = failed) => {
  mockList.mockResolvedValue([r]);
  await act(async () => {
    tree = create(createElement(TransfersScreen));
  });
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAttemptsLeft = false;
  reachabilityStore.setState({}, true);
});
afterEach(() => act(async () => tree.unmount()));

describe('a transfer waiting for an offline computer', () => {
  it('is listed as waiting for the computer, not as one that could not finish', async () => {
    await answer(false);
    await show();
    expect(screenText()).toContain('Waiting for computer');
    expect(screenText()).not.toContain('Failed');
    expect(screenText()).not.toContain('Trying again soon');
  });

  it('is shown the same way while timed attempts are left, even if the computer answers', async () => {
    mockAttemptsLeft = true;
    await answer(true);
    await show();
    expect(screenText()).toContain('Waiting for computer');
    expect(screenText()).not.toContain('Failed');
  });

  it('could not finish once the computer answers and no attempt is left', async () => {
    await answer(false);
    await show();
    await answer(true);
    expect(screenText()).toContain('Failed');
    expect(screenText()).not.toContain('Waiting for computer');
  });

  it('does not wait for a computer that is no longer paired', async () => {
    await show({ ...failed, hostId: 'forgotten' });
    expect(screenText()).toContain('Failed');
    expect(screenText()).not.toContain('Waiting for computer');
  });

  it('keeps other failures under could not finish', async () => {
    await answer(false);
    await show({ ...failed, error: 'FORBIDDEN: no' });
    expect(screenText()).toContain('Failed');
    expect(screenText()).not.toContain('Waiting for computer');
  });
});

describe('the actions of a waiting transfer', () => {
  const button = (label: string) => nodes('Button').find((n) => n.props.label === label);
  const openRow = () => act(async () => tree.root.findAll((n) => n.props.accessibilityState?.expanded !== undefined && !!n.props.onPress)[0].props.onPress());
  const press = (label: string) => act(async () => button(label)!.props.onPress());
  beforeEach(() => answer(false));

  it('offers cancel and removal, and cancels the transfer', async () => {
    await show();
    await openRow();
    expect(button('Remove from list')).toBeDefined();
    await press('Cancel');
    expect(mockCancel.mock.calls).toEqual([['d1']]);
  });

  it('says so when the cancel is refused', async () => {
    mockCancel.mockRejectedValueOnce(new Error('engine gone'));
    await show();
    await openRow();
    await press('Cancel');
    expect(mockToastError).toHaveBeenCalledTimes(1);
  });

  it('retries at once from the row', async () => {
    await show();
    await press('Retry now');
    expect(mockResume.mock.calls).toEqual([['d1']]);
  });

  it('offers no cancel for a transfer that could not finish', async () => {
    await show({ ...failed, error: 'FORBIDDEN: no' });
    await openRow();
    expect(button('Cancel')).toBeUndefined();
    expect(button('Remove from list')).toBeDefined();
    expect(button('Retry')).toBeDefined();
  });
});
