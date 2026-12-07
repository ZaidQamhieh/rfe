import { KeyboardAvoidingView } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { PromptDialog } from './Prompts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('lucide-react-native', () => new Proxy({}, { get: () => () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

// Android does not resize an edge-to-edge modal for the keyboard, so without a behavior it covers Save and Cancel.
it('moves a prompt dialog out of the keyboard\'s way', async () => {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<PromptDialog visible title="Address" confirmLabel="Save" onSubmit={() => {}} onCancel={() => {}} />);
  });
  expect(root.root.findByType(KeyboardAvoidingView).props.behavior).toBe('padding');
  await act(async () => root.unmount());
});
