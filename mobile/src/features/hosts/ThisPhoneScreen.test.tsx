import { act, createElement, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import { openFileExternal, openPublicUri, type TransferRecord } from '../../core/native';
import { t } from '../../i18n';
import { ThisPhoneScreen } from './ThisPhoneScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockInfo = jest.fn();
let mockRecords: TransferRecord[] = [];

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }), useFocusEffect: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../core/native', () => ({
  offlineBodies: { totalBytes: () => Promise.resolve(0) },
  openFileExternal: jest.fn(),
  openPublicUri: jest.fn(),
}));
jest.mock('../../design/components', () => {
  const react = jest.requireActual<typeof import('react')>('react');
  const host = (name: string) => (p: { children?: ReactNode }) => react.createElement(name, p, p.children);
  return { Text: host('Text'), Row: host('Row'), Emoji: () => null, useToast: () => ({ info: mockInfo }) };
});
jest.mock('../../design/theme', () => ({ useScheme: () => ({}) }));
jest.mock('../../state/collections', () => ({ useCollections: () => [] }));
jest.mock('../photoBackup/photoBackupService', () => ({ photoBackupStore: {} }));
jest.mock('../explorer/entryEmoji', () => ({ emojiNameFor: () => 'file' }));
jest.mock('../preview/externalFiles', () => ({ externalMime: () => 'application/octet-stream' }));
jest.mock('./useHosts', () => ({ useHosts: () => [] }));
jest.mock('./useTransfers', () => ({ useTransfers: () => mockRecords }));
jest.mock('../explorer/useExplorer', () => ({ rewindExplorers: jest.fn() }));

const PRIVATE = '/data/user/0/app/files/downloads/d1/huge.bin';
const record: TransferRecord = { id: 'd1', hostId: 'h1', address: 'a', remotePath: '/dl/huge.bin', destPath: PRIVATE, state: 'DONE', received: 5, total: 5, error: null };

let tree: ReactTestRenderer;
const row = () => tree.root.findAll((n) => (n.type as unknown) === 'Row' && n.props.title === 'huge.bin')[0]!;
const show = (r: TransferRecord) => {
  mockRecords = [r];
  return act(async () => {
    tree = create(createElement(ThisPhoneScreen));
  });
};

beforeEach(() => jest.clearAllMocks());
afterEach(() => act(async () => tree.unmount()));

it('opens a download that could only be kept in app storage', async () => {
  (openFileExternal as jest.Mock).mockResolvedValue(true);
  await show(record);
  await act(async () => row().props.onPress());
  expect(openFileExternal).toHaveBeenCalledWith(PRIVATE, 'application/octet-stream');
  expect(openPublicUri).not.toHaveBeenCalled();
});

it('opens a published download by its public address', async () => {
  (openPublicUri as jest.Mock).mockResolvedValue(true);
  await show({ ...record, publicUri: 'content://downloads/1' });
  await act(async () => row().props.onPress());
  expect(openPublicUri).toHaveBeenCalledWith('content://downloads/1', 'application/octet-stream');
  expect(openFileExternal).not.toHaveBeenCalled();
});

it('says so when the file cannot be handed over', async () => {
  (openFileExternal as jest.Mock).mockRejectedValue(new Error('no root'));
  await show(record);
  await act(async () => row().props.onPress());
  expect(mockInfo).toHaveBeenCalledWith(t('trHandOffFailed'));
});
