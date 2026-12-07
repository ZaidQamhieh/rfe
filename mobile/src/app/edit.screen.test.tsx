import { act, createElement, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import { AgentApiError } from '../core/api/agentClient';
import { useEditorSession } from '../features/preview/session';
import { pendingChanges } from '../features/transfers/pendingStore';
import { t } from '../i18n';
import Editor from './edit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockClient = { putContent: jest.fn() };

jest.mock('../services', () => ({
  keyValue: { get: async () => null, set: async () => {}, remove: async () => {} },
  clientForHost: async () => mockClient,
}));
jest.mock('../design/components', () => {
  const react = jest.requireActual('react');
  const box = (name: string) => ({ children, ...p }: { children?: ReactNode }) => react.createElement(name, p, children);
  return { Pressable: box('Pressable'), Text: box('Text'), useDialogs: () => ({}), useToast: () => ({ success: jest.fn(), error: jest.fn(), info: jest.fn() }) };
});
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('expo-file-system', () => ({ File: class {} }));
jest.mock('expo-router', () => ({ Stack: { Screen: () => null }, useNavigation: () => ({ addListener: () => () => {}, goBack: () => {} }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('../features/preview/PreviewChrome', () => ({ PreviewIconButton: () => null }));
jest.mock('../features/preview/viewers/TextViewer', () => ({ MONO: {} }));
jest.mock('../features/hosts/useHostStatus', () => ({ useHostOffline: () => ({ offline: false }) }));
jest.mock('../features/preview/previewFile', () => ({ fetchPreviewFile: jest.fn(), MAX_EDITABLE_BYTES: 1 }));

const host = { id: 'h1', label: 'PC', address: 'pc:1' };
const entry = { name: 'a.txt', path: '/d/a.txt', isDir: false, size: 3, modified: 'm1', isSymlink: false };

it('queues a text save made offline with the version it was based on, and shows it again on reopening', async () => {
  mockClient.putContent.mockRejectedValue(new AgentApiError(0, 'CONNECTION', 'no answer'));
  useEditorSession.setState({ session: { host, entry, text: 'old' } });
  let tree!: ReactTestRenderer;
  const open = () =>
    act(async () => {
      tree = create(createElement(Editor));
    });
  const input = () => tree.root.find((n) => typeof n.props.onChangeText === 'function' && typeof n.type !== 'string');
  await open();
  await act(async () => input().props.onChangeText('typed'));
  await act(async () => tree.root.find((n) => String(n.type) === 'Pressable' && n.props.accessibilityLabel === t('saveButton')).props.onPress());
  expect(pendingChanges.list()).toMatchObject([{ kind: 'save', path: '/d/a.txt', text: 'typed', baseModified: 'm1', overwrite: false }]);
  await act(async () => tree.unmount());
  await open();
  expect(input().props.defaultValue).toBe('typed');
  await act(async () => tree.unmount());
});
