import { act, createElement } from 'react';
import { create } from 'react-test-renderer';

import { PreviewActions } from './PreviewInfo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('../../services', () => ({}));
jest.mock('../../design/components/useReducedMotion', () => ({ useReducedMotion: () => true }));
jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('../../design/theme', () => ({ useScheme: () => ({}), useRoles: () => ({}) }));
jest.mock('../../design/components', () => ({ DuoIcon: () => null, Text: () => null, Pressable: 'Pressable' }));

const render = (bytesBlocked: boolean) => {
  let r!: ReturnType<typeof create>;
  act(() => {
    r = create(createElement(PreviewActions, { onShare: () => {}, onSave: () => {}, onOpen: () => {}, onDelete: () => {}, bytesBlocked }));
  });
  return r;
};
const disabledOf = (r: ReturnType<typeof create>, label: string) => r.root.findAll((n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')[0].props.disabled;

describe('preview actions with no way to get the file', () => {
  it('gray Share, Save and Open but not Delete', () => {
    const r = render(true);
    for (const l of ['Share', 'Save to phone', 'Open elsewhere']) expect(disabledOf(r, l)).toBe(true);
    expect(disabledOf(r, 'Delete')).toBeFalsy();
  });
  it('leave all four enabled otherwise', () => {
    const r = render(false);
    for (const l of ['Share', 'Save to phone', 'Open elsewhere', 'Delete']) expect(disabledOf(r, l)).toBeFalsy();
  });
});
