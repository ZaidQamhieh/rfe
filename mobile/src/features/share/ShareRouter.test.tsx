import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';

import { t } from '../../i18n';
import { ShareRouter } from './ShareRouter';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockPush = jest.fn();
const mockInfo = jest.fn();
const mockRouter = { push: mockPush };
const mockToast = { info: mockInfo };
let mockShare: Record<string, unknown>;

jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('expo-share-intent', () => ({ useShareIntentContext: () => mockShare }));
jest.mock('../../design/components', () => ({ useToast: () => mockToast }));

const idle = { files: null, text: null, webUrl: null, type: null };
const context = (shareIntent: object, extra: object = {}) => ({
  hasShareIntent: false,
  shareIntent,
  resetShareIntent: jest.fn(),
  error: null,
  ...extra,
});

let tree: ReactTestRenderer;
const mount = () => act(async () => { tree = create(createElement(ShareRouter)); });
const rerender = () => act(async () => { tree.update(createElement(ShareRouter)); });

beforeEach(() => jest.clearAllMocks());
afterEach(() => act(async () => tree.unmount()));

test('a normal launch shows no notice and opens nothing', async () => {
  mockShare = context(idle);
  await mount();
  expect(mockInfo).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
});

test('a share with files opens the upload screen', async () => {
  mockShare = context({ ...idle, files: [{ path: 'file:///a.txt' }], type: 'file' }, { hasShareIntent: true });
  await mount();
  expect(mockPush).toHaveBeenCalledWith('/share');
  expect(mockInfo).not.toHaveBeenCalled();
});

test('a share that carried neither text nor a file shows the notice once, also after the app remounts it', async () => {
  // What the library reports for such a share: a media type with no files, and hasShareIntent false.
  const empty = { ...idle, type: 'media' };
  mockShare = context(empty);
  await mount();
  // The library hands out a new reset function on every render and keeps the empty value.
  mockShare = context(empty);
  await rerender();
  await act(async () => tree.unmount());
  await mount();
  expect(mockInfo.mock.calls).toEqual([[t('shareNothingBody')]]);
});

test('a file share with no stream shows the notice and clears the error', async () => {
  const reset = jest.fn();
  mockShare = context(idle, { error: 'empty uri for file sharing: android.intent.action.SEND', resetShareIntent: reset });
  await mount();
  expect(mockInfo).toHaveBeenCalledWith(t('shareNothingBody'));
  expect(reset).toHaveBeenCalled();
});

test('an error about an intent that is not a share shows no notice', async () => {
  mockShare = context(idle, { error: 'Invalid action for file sharing: android.intent.action.VIEW' });
  await mount();
  expect(mockInfo).not.toHaveBeenCalled();
});

test('a share whose files could not be read at all shows the notice', async () => {
  const reset = jest.fn();
  mockShare = context(idle, { error: 'cannot read the shared files: no content', resetShareIntent: reset });
  await mount();
  expect(mockInfo).toHaveBeenCalledWith(t('shareReadFailed'));
  expect(reset).toHaveBeenCalled();
});
