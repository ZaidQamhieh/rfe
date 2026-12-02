import { act, createElement, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import { t } from '../../i18n';
import { PendingChangesSection } from './PendingChangesSection';
import { pendingChanges } from './pendingStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockConfirm = jest.fn();
jest.mock('../../services', () => ({ keyValue: { get: async () => null, set: async () => {}, remove: async () => {} } }));
jest.mock('../../design/components', () => {
  const react = jest.requireActual('react');
  const box = (name: string) => ({ children, ...p }: { children?: ReactNode }) => react.createElement(name, p, children);
  return { Button: box('Button'), Text: box('Text'), useDialogs: () => ({ confirm: mockConfirm }), useToast: () => ({ error: jest.fn() }) };
});

let tree: ReactTestRenderer;
const labels = () => tree.root.findAll((n) => String(n.type) === 'Button').map((n) => n.props.label as string);
const press = (label: string) => act(async () => tree.root.find((n) => String(n.type) === 'Button' && n.props.label === label).props.onPress());

afterEach(async () => {
  await act(async () => tree.unmount());
});

it('lists a waiting change as cancellable and asks before throwing typed text away', async () => {
  await pendingChanges.add('h1', [{ kind: 'save', path: '/d/a.txt', text: 'typed', baseModified: 'm', overwrite: false }]);
  await act(async () => {
    tree = create(createElement(PendingChangesSection, { nameOf: () => 'PC' }));
  });
  expect(labels()).toEqual([t('cancelButton')]);
  mockConfirm.mockResolvedValueOnce(false);
  await press(t('cancelButton'));
  expect(pendingChanges.list()).toHaveLength(1);
  mockConfirm.mockResolvedValueOnce(true);
  await press(t('cancelButton'));
  expect(pendingChanges.list()).toHaveLength(0);
});
