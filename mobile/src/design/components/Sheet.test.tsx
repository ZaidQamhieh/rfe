import { Modal, View } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { BottomSheet } from './Sheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

describe('BottomSheet', () => {
  // A tap at the centre of "Close" lands on whatever covers that point, so Close must not lie behind the sheet itself.
  it('keeps its Close target clear of the sheet, so a centre tap on it closes', async () => {
    const onClose = jest.fn();
    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(
        <BottomSheet visible onClose={onClose}>
          <View testID="content" />
        </BottomSheet>,
      );
    });
    const close = root.root.findByType(Modal).findAll((n) => n.props.accessibilityLabel === 'Close' && typeof n.props.onPress === 'function')[0]!;
    expect(close.findAll((n) => n.props.testID === 'content')).toHaveLength(0);
    expect(root.root.findAll((n) => n.props.testID === 'content').length).toBeGreaterThan(0);
    await act(async () => close.props.onPress());
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });
});
