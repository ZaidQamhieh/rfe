import { act, createElement, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

// The screen under test is a route file; a test placed beside it under app/ would itself become a route.
// eslint-disable-next-line no-restricted-imports
import Share from '../../app/share';
import { AgentApiError } from '../../core/api/agentClient';
import { t } from '../../i18n';
import { clientForHost } from '../../services';
import { enqueueUploads } from '../transfers/enqueueUploads';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockRouter = { replace: jest.fn(), back: jest.fn(), canGoBack: () => false };
const mockHosts = [{ id: 'a', label: 'PC', address: 'a:1' }];
const mockShare = { shareIntent: { files: [{ path: 'file:///a.txt', fileName: 'a.txt', size: 1 }] }, resetShareIntent: jest.fn() };
let mockPicker: { originPath?: string; onPick: (dir: string) => void } | null = null;

jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('expo-share-intent', () => ({ useShareIntentContext: () => mockShare }));
jest.mock('../explorer/entryEmoji', () => ({ emojiNameFor: () => 'page_facing_up' }));
jest.mock('../../services', () => ({ clientForHost: jest.fn(), keyValue: {} }));
jest.mock('../hosts/useHosts', () => ({ useHosts: () => mockHosts }));
const mockPc = { offline: false };
jest.mock('../hosts/useHostStatus', () => ({ useHostOffline: () => ({ offline: mockPc.offline, reason: mockPc.offline ? 'Computer offline' : null }) }));
jest.mock('../explorer/rootsCache', () => ({ loadRoots: async () => ({ roots: ['/srv/shared'] }) }));
jest.mock('../explorer/useConflictPrompt', () => ({ useConflictPrompt: () => jest.fn() }));
jest.mock('../explorer/DestinationPicker', () => ({
  DestinationPicker: (props: NonNullable<typeof mockPicker>) => {
    mockPicker = props;
    return null;
  },
}));
jest.mock('../transfers/enqueueUploads', () => ({ enqueueUploads: jest.fn(), PartialUploadError: class extends Error {} }));
const mockDiscard = jest.fn();
jest.mock('./shareCopies', () => ({ discardShareCopies: (files: unknown) => mockDiscard(files) }));
jest.mock('../../design/components', () => {
  const { createElement: h } = jest.requireActual('react');
  return {
    Text: ({ children }: { children?: ReactNode }) => children ?? null,
    Button: (props: object) => h('button', props),
    Loading: () => null,
    Emoji: () => null,
    RadioMark: () => null,
    Row: () => null,
    Group: ({ children }: { children?: ReactNode }) => children ?? null,
    Pressable: ({ children }: { children?: ReactNode }) => children ?? null,
    StatePage: ({ line, children }: { line?: string; children?: ReactNode }) => h('state', null, line, children),
    useToast: () => ({ info: jest.fn(), error: jest.fn(), success: jest.fn() }),
  };
});
jest.mock('../../design/theme', () => ({ useScheme: () => ({ error: '#f00' }) }));

let tree: ReactTestRenderer;
const chooseButton = () => tree.root.findAll((n) => (n.type as unknown) === 'button' && n.props.label === t('shareChooseFolder', { host: 'PC' }))[0];

/** Opens the share screen and its folder picker. */
async function openPicker() {
  await act(async () => {
    tree = create(createElement(Share));
  });
  await act(async () => chooseButton().props.onPress());
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPicker = null;
});
afterEach(() => act(async () => tree.unmount()));

test('a refused folder leaves the share screen open with the reason, until another folder is chosen', async () => {
  (clientForHost as jest.Mock).mockResolvedValue({ list: jest.fn().mockRejectedValue(new AgentApiError(403, 'FORBIDDEN', 'forbidden')) });
  await openPicker();
  await act(async () => mockPicker!.onPick('/srv'));
  expect(JSON.stringify(tree.toJSON())).toContain(t('destinationRefused'));
  expect(chooseButton().props.busy).toBe(false);
  expect(enqueueUploads).not.toHaveBeenCalled();
  expect(mockRouter.replace).not.toHaveBeenCalled();
  expect(mockShare.resetShareIntent).not.toHaveBeenCalled();
  await act(async () => chooseButton().props.onPress());
  expect(JSON.stringify(tree.toJSON())).not.toContain(t('destinationRefused'));
});

test('choosing a folder is grayed, with the reason, while the computer is offline', async () => {
  mockPc.offline = true;
  await act(async () => {
    tree = create(createElement(Share));
  });
  expect(chooseButton().props.disabled).toBe(true);
  expect(JSON.stringify(tree.toJSON())).toContain('Computer offline');
  mockPc.offline = false;
});

test('the shared folder itself can be the upload destination', async () => {
  await openPicker();
  expect(mockPicker!.originPath).toBeUndefined();
});

test('files the phone could not read are reported, not silently left out', async () => {
  const all = mockShare.shareIntent.files;
  mockShare.shareIntent = { files: [...all, { path: 'content://x/2', fileName: 'b.txt', size: 1 }] };
  await openPicker();
  expect(JSON.stringify(tree.toJSON())).toContain(t('shareUnreadable', { count: 1 }));
  mockShare.shareIntent = { files: all };
});

test('cancelling deletes the copies made for this share', async () => {
  await act(async () => {
    tree = create(createElement(Share));
  });
  const cancel = tree.root.findAll((n) => (n.type as unknown) === 'button' && n.props.label === t('cancelButton'))[0]!;
  await act(async () => cancel.props.onPress());
  expect(mockDiscard).toHaveBeenCalledWith([{ name: 'a.txt', uri: 'file:///a.txt', size: 1 }]);
});
