import type { ComponentProps } from 'react';

import { Button } from './Button';
import { useRetryBusy } from './useRetryBusy';

type Props = Omit<ComponentProps<typeof Button>, 'onPress' | 'busy'> & { onRetry: () => void | Promise<unknown> };

/** A retry button that shows a spinner while the attempt runs, so a retry that fails again is still seen as an attempt. */
export function RetryButton({ onRetry, ...rest }: Props) {
  const { busy, run } = useRetryBusy(onRetry);
  return <Button {...rest} busy={busy} onPress={run} />;
}
