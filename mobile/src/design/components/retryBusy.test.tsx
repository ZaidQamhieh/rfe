import { act, createElement } from 'react';
import { create } from 'react-test-renderer';

import { RETRY_MIN_MS } from './useRetryBusy';
import { RetryButton } from './RetryButton';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('./Button', () => ({ Button: 'Button' }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('shows a busy retry for at least the minimum time, runs the retry once, then is ready again', async () => {
  const onRetry = jest.fn(() => Promise.reject(new Error('still offline')));
  let r!: ReturnType<typeof create>;
  await act(async () => {
    r = create(createElement(RetryButton, { label: 'Retry', onRetry }));
  });
  const btn = () => r.root.findByType('Button' as never);
  expect(btn().props.busy).toBe(false);
  await act(async () => {
    btn().props.onPress();
    btn().props.onPress();
  });
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(btn().props.busy).toBe(true);
  await act(async () => {
    jest.advanceTimersByTime(RETRY_MIN_MS);
  });
  expect(btn().props.busy).toBe(false);
});
