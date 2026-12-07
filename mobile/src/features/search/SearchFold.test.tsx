import { act, type ReactNode } from 'react';
import { create, type ReactTestInstance } from 'react-test-renderer';

import { t } from '../../i18n';
import { SearchFold } from './SearchFold';
import { defaultFilters, type SearchFilters } from './searchLogic';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The fold's own logic is under test, not the design system: every design component renders as a plain element.
jest.mock('../../design/components', () => {
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  const plain = (name: string) => {
    const Plain = (p: { children?: ReactNode }) => createElement(name, p, p.children);
    Plain.displayName = name;
    return Plain;
  };
  return { Button: plain('Button'), DuoIcon: plain('DuoIcon'), Emoji: plain('Emoji'), Group: plain('Group'), MockupSwitch: plain('MockupSwitch'), Pressable: plain('Pressable'), RadioMark: plain('RadioMark'), Text: plain('Text') };
});
jest.mock('lucide-react-native', () => ({ ChevronDown: () => null, ChevronRight: () => null, ChevronUp: () => null, LayoutGrid: () => null, SlidersHorizontal: () => null }));
jest.mock('../../design/theme', () => ({ useScheme: () => new Proxy({}, { get: () => '#000000' }) }));

const button = (root: ReactTestInstance, label: string) => root.find((n) => (n.type as unknown) === 'Button' && n.props.label === label);

describe('SearchFold reset', () => {
  it('goes back to the screen\'s own scope, not always to "from here"', async () => {
    const applied: SearchFilters[] = [];
    const current: SearchFilters = { ...defaultFilters(false), includeHidden: true };
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<SearchFold open filters={current} summary="pc" folder={null} canSearchContent={false} defaultFromHere={false} resultCount={3} onToggle={() => undefined} onChange={(f) => applied.push(f)} />);
    });
    await act(async () => button(tree.root, t('resetButton')).props.onPress());
    expect(applied).toEqual([{ ...defaultFilters(), fromHere: false }]);
  });
});
