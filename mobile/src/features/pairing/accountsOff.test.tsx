import type { ReactElement } from 'react';
import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import { AccountScreen } from './AccountScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockReplace = jest.fn();
let mockParams: { address?: string } = {};
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ replace: mockReplace, dismissTo: jest.fn(), push: jest.fn(), back: jest.fn() }),
}));
jest.mock('../../design/components', () => {
  const { createElement: h } = jest.requireActual<typeof import('react')>('react');
  const plain = (name: string) => (p: { children?: unknown }) => h(name, p as object, p.children as never);
  const toast = { error: jest.fn(), success: jest.fn() };
  return { Button: plain('Button'), PageHead: plain('PageHead'), Text: plain('Text'), useToast: () => toast };
});
jest.mock('../hosts/LumenRows', () => ({ StackTopBar: () => null }));
jest.mock('./AccountForm', () => ({ AccountForm: 'AccountForm' }));
jest.mock('./AccountServerForm', () => ({ AccountServerForm: 'AccountServerForm' }));
// The phone's network is the only fake: a computer whose health says accounts are off.
jest.mock('../../services', () => ({
  pairingDeps: {
    probe: async () => 'ab'.repeat(32),
    transport: { request: async () => ({ status: 200, headers: {}, bodyText: JSON.stringify({ accountsOn: false }) }) },
  },
}));

async function render(el: ReactElement): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(el);
  });
  return tree;
}

const press = async (tree: ReactTestRenderer, label: string) => {
  const button = tree.root.find((n) => String(n.type) === 'Button' && n.props.label === label);
  await act(async () => button.props.onPress());
};

describe('a computer with accounts off', () => {
  beforeEach(() => {
    mockReplace.mockClear();
    mockParams = {};
  });

  it('offers the code scanner and asking the computer, so the screen is not a dead end', async () => {
    mockParams = { address: '10.0.0.2:8765' };
    const tree = await render(createElement(AccountScreen, { mode: 'register' }));
    await press(tree, 'Scan code');
    expect(mockReplace).toHaveBeenLastCalledWith('/pair/scan');
    await press(tree, 'Ask the computer to allow this phone');
    expect(mockReplace).toHaveBeenLastCalledWith({ pathname: '/pair/request', params: { address: '10.0.0.2:8765' } });
  });

  it('offers the same routes when the address was typed into the form', async () => {
    const tree = await render(createElement(AccountScreen, { mode: 'login' }));
    const form = tree.root.find((n) => String(n.type) === 'AccountForm');
    await act(async () => form.props.onAccountsOff('10.0.0.9:8765'));
    await press(tree, 'Ask the computer to allow this phone');
    expect(mockReplace).toHaveBeenLastCalledWith({ pathname: '/pair/request', params: { address: '10.0.0.9:8765' } });
  });
});
