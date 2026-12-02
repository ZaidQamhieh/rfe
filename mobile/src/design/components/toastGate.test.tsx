import { act, createElement, useEffect } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import { offlineGate, patchSnapshot } from '../../core/reachability';
import { t } from '../../i18n';
import { ToastProvider, useToast } from './Toast';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('expo-haptics', () => ({ impactAsync: async () => {}, ImpactFeedbackStyle: {} }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock('../theme', () => ({ useScheme: () => ({}) }));
jest.mock('./Pressable', () => ({ Pressable: (p: object) => jest.requireActual('react').createElement('Pressable', p) }));
jest.mock('./Text', () => ({ Text: () => null }));

it('grays an Undo while the computer is offline', async () => {
  jest.useFakeTimers();
  function Show() {
    const toast = useToast();
    useEffect(() => toast.success('done', () => {}, offlineGate('toast-pc')), [toast]);
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(ToastProvider, null, createElement(Show)));
  });
  const undo = () => tree.root.find((n) => String(n.type) === 'Pressable' && n.props.accessibilityLabel === t('undoButton'));
  expect(undo().props.disabled).toBe(false);
  await act(async () => patchSnapshot('toast-pc', { checking: false, checkedAt: new Date(), health: null }));
  expect(undo().props.disabled).toBe(true);
  await act(async () => tree.unmount());
  jest.useRealTimers();
});
