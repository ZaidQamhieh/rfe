import { act, createElement, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import { t } from '../../i18n';
import { ShareLinkSheet } from './ShareLinkSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockError = jest.fn();
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('./activeShares', () => ({ liveLinkForPath: () => undefined, rememberResolvedPath: jest.fn() }));
jest.mock('../../design/components', () => {
  const react = jest.requireActual('react');
  const box = (name: string) => ({ children, ...p }: { children?: ReactNode }) => react.createElement(name, p, children);
  return { BottomSheet: box('BottomSheet'), Button: box('Button'), Segmented: box('Segmented'), SheetHead: box('SheetHead'), Text: box('Text'), useToast: () => ({ error: mockError, success: jest.fn() }) };
});

it('says why and makes no link while the computer is offline', async () => {
  const client = { listShareLinks: async () => [], mintShareLink: jest.fn() };
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(ShareLinkSheet, { visible: true, client: client as never, path: '/d/a.txt', fileName: 'a.txt', disabledReason: t('offlineReason'), onClose: () => {} }));
  });
  const button = tree.root.find((n) => String(n.type) === 'Button' && n.props.label === t('shareSheetCreate'));
  expect(button.props.disabled).toBe(true);
  expect(tree.root.findAll((n) => String(n.type) === 'Text' && n.props.children === t('offlineReason'))).toHaveLength(1);
  await act(async () => button.props.onPress());
  expect(client.mintShareLink).not.toHaveBeenCalled();
  expect(mockError).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});
