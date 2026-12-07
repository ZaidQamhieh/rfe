import { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import { UpdateBanner } from './UpdateBanner';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockPush = jest.fn();

jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('lucide-react-native', () => ({ ChevronRight: () => null, Download: () => null, X: () => null }));
jest.mock('../../design/components', () => {
  const React = jest.requireActual('react');
  return {
    Pressable: ({ onPress, children }: { onPress: () => void; children: unknown }) => React.createElement('Pressable', { onPress }, children),
    Text: ({ children }: { children: unknown }) => React.createElement('Text', null, children),
  };
});
jest.mock('../../design/theme', () => ({ useScheme: () => ({}) }));
jest.mock('./useUpdate', () => ({
  useSessionUpdate: () => ({ versionName: '9.9.9', versionCode: 7, size: 1000, url: 'https://example.invalid/app.apk', sha256: 'cd'.repeat(32) }),
}));
jest.mock('./updateService', () => ({ dismissedCode: jest.fn().mockResolvedValue(0), dismissUpdate: jest.fn() }));

describe('UpdateBanner', () => {
  it('opens the release page', async () => {
    let tree: ReactTestRenderer | undefined;
    await act(async () => {
      tree = create(<UpdateBanner />);
    });
    await act(async () => {
      (tree as ReactTestRenderer).root.findAllByType('Pressable' as never)[0].props.onPress();
    });
    expect(mockPush).toHaveBeenCalledWith('/update');
  });
});
