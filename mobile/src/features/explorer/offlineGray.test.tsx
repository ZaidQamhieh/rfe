import { act, createElement, type ReactElement, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import { patchSnapshot, reachabilityStore } from '../../core/reachability';
import { t } from '../../i18n';
import { BrowseHeader, SelectionBar, SelectionTools } from './Bars';
import { BatchRenameSheet } from './BatchRenameSheet';
import { ChmodDialog } from './ChmodDialog';
import { CreateMenu } from './CreateMenu';
import { DestinationPicker } from './DestinationPicker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockPrompt = jest.fn();
const mockCreateFolder = jest.fn();
const mockPicker = { loading: false, folders: [], error: null, rootsKnown: true, pathStack: ['/d'], load: jest.fn(), createFolder: mockCreateFolder };

jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ useFocusEffect: () => {} }));
jest.mock('../hosts/reachabilityMonitor', () => ({ watchHost: () => () => {}, updateWatchedHost: () => {}, refreshHost: () => {} }));
jest.mock('../../services', () => ({ clientForHost: jest.fn() }));
jest.mock('../../state/settings', () => ({ useResolvedVisibility: () => ({}) }));
jest.mock('./destinationPicker', () => {
  const { createStore } = jest.requireActual('zustand/vanilla');
  return { createDestinationPicker: () => Object.assign(createStore(() => mockPicker), mockPicker), destinationError: String, pickerPath: () => '/d' };
});
jest.mock('./Breadcrumb', () => ({ BreadcrumbBar: () => null }));
jest.mock('../../design/theme', () => ({ useScheme: () => ({}), useRoles: () => ({}) }));
jest.mock('../../design/components', () => {
  const { createElement: h } = jest.requireActual('react');
  const host = (name: string) => ({ children, ...p }: { children?: ReactNode }) => h(name, p, children);
  return {
    ...Object.fromEntries(['Pressable', 'Button', 'Chip', 'ActionListTile', 'TextField', 'Segmented'].map((n) => [n, host(n)])),
    ...Object.fromEntries(['Text', 'BottomSheet', 'ActionListCard', 'SheetHero', 'SheetHead', 'IconTile', 'DuoIcon', 'EmptyState', 'ErrorRetry', 'ListingSkeleton', 'StatePill', 'SheetScroll'].map((n) => [n, ({ children }: { children?: ReactNode }) => children ?? null])),
    useDialogs: () => ({ prompt: mockPrompt }),
    useToast: () => ({ success: jest.fn(), error: jest.fn(), info: jest.fn() }),
  };
});

const pc = { id: 'gray', label: 'PC', address: 'pc:1' };
const noop = () => {};
let tree: ReactTestRenderer;
const mount = (el: ReactElement) =>
  act(async () => {
    tree = create(el);
  });
const goOffline = () => act(async () => patchSnapshot(pc.id, { checking: false, checkedAt: new Date(), health: null }));
const one = (type: string, label: string) => tree.root.find((n) => String(n.type) === type && (n.props.label ?? n.props.accessibilityLabel) === label);

beforeEach(() => {
  jest.clearAllMocks();
  reachabilityStore.setState({}, true);
});
afterEach(() => act(async () => tree.unmount()));

it('grays cut, copy, compress and extract while offline, and leaves the queued download and delete', async () => {
  await mount(createElement(SelectionBar, { count: 1, offline: true, onCut: noop, onCopy: noop, onCompress: noop, onExtract: noop, onDownload: noop, onDelete: noop }));
  for (const k of ['cutButton', 'copyButton', 'compressButton', 'extractButton'] as const) expect(one('Pressable', t(k)).props.disabled).toBe(true);
  for (const k of ['downloadButton', 'deleteButton'] as const) expect(one('Pressable', t(k)).props.disabled).toBe(false);
});

it('hands a disabled selection tool on to its chip', async () => {
  await mount(createElement(SelectionTools, { count: 1, canModify: true, extras: [{ key: 'dup', label: 'Dup', icon: (() => null) as never, onPress: noop, disabled: true }], onInvertSelection: noop, onRename: noop, onBatchRename: noop, onBookmark: noop, onDetails: noop }));
  expect(one('Chip', 'Dup').props.disabled).toBe(true);
});

it('grays the folder Search while offline', async () => {
  const props = { title: 'Docs', isFav: false, isCurrentFolderPinned: false, canCreate: true, onSearch: noop, onOverflow: noop };
  await mount(createElement(BrowseHeader, { ...props, searchDisabled: true }));
  expect(one('Pressable', t('searchTooltip')).props.disabled).toBe(true);
  await act(async () => tree.unmount());
  await mount(createElement(BrowseHeader, props));
  expect(one('Pressable', t('searchTooltip')).props.disabled).toBe(false);
});

it('grays paste in the New menu', async () => {
  await mount(createElement(CreateMenu, { visible: true, canModify: true, pasteLabel: 'Paste', pasteDisabled: true, onPaste: noop, onClose: noop, onNewFolder: noop, onNewFile: noop }));
  expect(one('ActionListTile', 'Paste').props.disabled).toBe(true);
});

it('grays a batch rename that cannot be applied, with the reason', async () => {
  await mount(createElement(BatchRenameSheet, { visible: true, names: ['a', 'b'], onClose: noop, onApply: noop, blocked: () => t('offlineReason') }));
  expect(one('Button', t('renameNItems', { count: 2 })).props.disabled).toBe(true);
});

it('grays Apply in the permissions dialog', async () => {
  await mount(createElement(ChmodDialog, { visible: true, entry: { name: 'a', path: '/a', isDir: false, isSymlink: false }, client: {} as never, onClose: noop, onApplied: noop, disabledReason: t('offlineReason') }));
  expect(one('Button', t('applyButton')).props.disabled).toBe(true);
});

const picker = () => createElement(DestinationPicker, { visible: true, host: pc, startPath: '/d', title: 'To', confirmLabel: 'Move', onPick: noop, onClose: noop });

it('grays New folder and the confirm button in the folder picker while offline', async () => {
  await mount(picker());
  expect(one('Button', t('newFolderButton')).props.disabled).toBe(false);
  await goOffline();
  expect(one('Button', t('newFolderButton')).props.disabled).toBe(true);
  expect(one('Button', 'Move').props.disabled).toBe(true);
});

it('offers a folder name that failed to be created again', async () => {
  await mount(picker());
  mockPrompt.mockResolvedValueOnce('Trip').mockResolvedValueOnce(null);
  mockCreateFolder.mockRejectedValueOnce(new Error('down'));
  await act(async () => one('Button', t('newFolderButton')).props.onPress());
  await act(async () => one('Button', t('newFolderButton')).props.onPress());
  expect(mockPrompt.mock.calls[1][0].initialValue).toBe('Trip');
});
