import { act, createElement, type ReactNode } from 'react';
import { Keyboard, KeyboardAvoidingView, TextInput } from 'react-native';
import { create, type ReactTestRenderer } from 'react-test-renderer';

// The screen under test is a route file; a test placed beside it under app/ would itself become a route.
// eslint-disable-next-line no-restricted-imports
import Editor from '../../app/edit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockSession = { host: { id: 'a' }, entry: { path: '/d/long.txt', name: 'long.txt' }, text: 'line' };

jest.mock('expo-file-system', () => ({ File: class {} }));
jest.mock('expo-router', () => ({ Stack: { Screen: () => null }, useNavigation: () => ({ addListener: () => () => {} }) }));
jest.mock('lucide-react-native', () => ({ ArrowLeft: () => null, Check: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 48, left: 0, right: 0 }) }));
jest.mock('../../design/components', () => ({
  Pressable: ({ children }: { children?: ReactNode }) => children ?? null,
  Text: () => null,
  useDialogs: () => ({}),
  useToast: () => ({}),
}));
jest.mock('../../design/theme', () => ({ useScheme: () => ({}) }));
jest.mock('../hosts/useHostStatus', () => ({ useHostOffline: () => false }));
jest.mock('../../services', () => ({ clientForHost: jest.fn() }));
jest.mock('./PreviewChrome', () => ({ PreviewIconButton: () => null }));
jest.mock('./previewFile', () => ({ fetchPreviewFile: jest.fn(), MAX_EDITABLE_BYTES: 1 }));
jest.mock('./session', () => ({ useEditorSession: (pick: (s: object) => unknown) => pick({ session: mockSession }) }));
jest.mock('./textDecode', () => ({ decodeAsText: jest.fn() }));
jest.mock('../transfers/pendingChanges', () => ({ queueWhenOffline: jest.fn() }));
jest.mock('../transfers/pendingStore', () => ({ pendingChanges: { list: () => [] } }));
jest.mock('./viewers/TextViewer', () => ({ MONO: {} }));

test('the keyboard does not cover the end of the file being edited', async () => {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(Editor));
  });
  expect(tree.root.findByType(KeyboardAvoidingView).props.behavior).toBe('padding');
  await act(async () => tree.unmount());
});

test('no room is kept for the navigation bar the keyboard covers', async () => {
  const listeners: Record<string, () => void> = {};
  const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((name: string, run: () => void) => {
    listeners[name] = run;
    return { remove: () => {} };
  }) as unknown as typeof Keyboard.addListener);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(Editor));
  });
  const bottom = () => Object.assign({}, ...tree.root.findByType(TextInput).props.style).paddingBottom;
  expect(bottom()).toBe(64);
  await act(async () => listeners.keyboardDidShow());
  expect(bottom()).toBe(16);
  await act(async () => listeners.keyboardDidHide());
  expect(bottom()).toBe(64);
  await act(async () => tree.unmount());
  spy.mockRestore();
});
