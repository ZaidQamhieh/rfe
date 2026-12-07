import { act, createElement, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import { openFileExternal, openPublicUri, shareFileExternal, type TransferRecord } from '../../core/native';
import { t } from '../../i18n';
import { FinishedRow } from './TransferRows';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockInfo = jest.fn();

jest.mock('lucide-react-native', () => ({}));
jest.mock('../../core/native', () => ({
  openFileExternal: jest.fn(),
  openPublicUri: jest.fn(),
  shareFileExternal: jest.fn(),
  sha256File: jest.fn(),
  transfers: {},
}));
jest.mock('../../services', () => ({ clientForHost: jest.fn(), hostStore: {} }));
jest.mock('../../state/density', () => ({ useAppDensity: () => 'comfortable' }));
jest.mock('../../design/density', () => ({ rowDensity: () => ({}) }));
jest.mock('../../design/components/useReducedMotion', () => ({ useReducedMotion: () => true }));
jest.mock('../../design/theme', () => ({ useScheme: () => ({}) }));
jest.mock('../../design/components/ProgressBar', () => ({ ProgressBar: () => null }));
jest.mock('../../design/components', () => {
  const react = jest.requireActual<typeof import('react')>('react');
  const host = (name: string) => (p: { children?: ReactNode }) => react.createElement(name, p, p.children);
  return {
    Text: host('Text'),
    Button: host('Button'),
    AppBarIconButton: host('IconButton'),
    DuoIcon: () => null,
    Emoji: () => null,
        useToast: () => ({ info: mockInfo, error: jest.fn(), success: jest.fn() }),
  };
});
jest.mock('../explorer/entryEmoji', () => ({ emojiNameFor: () => 'file' }));
jest.mock('../preview/externalFiles', () => ({ externalMime: () => 'application/octet-stream' }));
jest.mock('./cancelTransfer', () => ({ cancelTransfer: jest.fn() }));
jest.mock('./useAutoRetry', () => ({ hasAutoRetryLeft: () => false }));

const PRIVATE = '/data/user/0/app/files/downloads/d1/huge.bin';
const base: TransferRecord = { id: 'd1', hostId: 'h1', address: 'a', remotePath: '/dl/huge.bin', destPath: PRIVATE, state: 'DONE', received: 5, total: 5, error: null };

let tree: ReactTestRenderer;
const nodes = (type: string) => tree.root.findAll((n) => (n.type as unknown) === type);
const screenText = () => nodes('Text').map((n) => [n.props.children].flat().join('')).join('\n');
const openButton = () => nodes('Button').find((n) => n.props.label === t('trOpen'));
const press = (run: () => void) => act(async () => run());
const button = (label: string) => nodes('Button').find((n) => n.props.label === label);
const openRow = () => press(() => tree.root.findAll((n) => n.props.accessibilityState?.expanded !== undefined && !!n.props.onPress)[0].props.onPress());
const show = (r: TransferRecord) =>
  act(async () => {
    tree = create(createElement(FinishedRow, { r, onForget: jest.fn(), onRetry: jest.fn() }));
  });

beforeEach(() => {
  jest.clearAllMocks();
  (openFileExternal as jest.Mock).mockResolvedValue(true);
  (shareFileExternal as jest.Mock).mockResolvedValue(true);
});
afterEach(() => act(async () => tree.unmount()));

it('says the copy to Downloads failed for lack of space', async () => {
  await show({ ...base, publishError: 'ERR_STORAGE_FULL' });
  expect(screenText()).toContain('Not enough space to copy to Downloads');
  expect(screenText()).toContain(t('transferSavedInAppStorage'));
});

it('keeps the message of any other copy failure', async () => {
  await show({ ...base, publishError: 'volume is read-only' });
  expect(screenText()).toContain('Could not copy to Downloads: volume is read-only');
});

it('shows no reason for a record from before reasons were kept', async () => {
  await show(base);
  expect(screenText()).not.toContain('copy to Downloads');
});

it('opens the app-storage copy from the row', async () => {
  await show({ ...base, publishError: 'ERR_STORAGE_FULL' });
  await openRow();
  await press(() => openButton()!.props.onPress());
  expect(openFileExternal).toHaveBeenCalledWith(PRIVATE, 'application/octet-stream');
  expect(openPublicUri).not.toHaveBeenCalled();
});

it('shares the app-storage copy from the row menu', async () => {
  await show(base);
  await openRow();
  await press(() => button(t('shareTooltip'))!.props.onPress());
  expect(shareFileExternal).toHaveBeenCalledWith(PRIVATE, 'application/octet-stream');
});

it('says so when the copy cannot be handed to another app', async () => {
  (openFileExternal as jest.Mock).mockRejectedValue(new Error('no root'));
  await show(base);
  await openRow();
  await press(() => openButton()!.props.onPress());
  expect(mockInfo).toHaveBeenCalledWith(t('trHandOffFailed'));
});

it('offers no open or share for an upload', async () => {
  await show({ ...base, direction: 'UPLOAD' });
  await openRow();
  expect(openButton()).toBeUndefined();
  expect(button(t('shareTooltip'))).toBeUndefined();
});