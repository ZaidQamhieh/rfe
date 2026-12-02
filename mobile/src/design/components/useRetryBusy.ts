import { useCallback, useEffect, useRef, useState } from 'react';

import { sleep } from '../../core/sleep';

/** How long a retry shows its spinner at least, so a quick failure is still seen as an attempt. */
export const RETRY_MIN_MS = 700;

/** Wraps a retry so its button shows a spinner while the attempt runs (and for at least RETRY_MIN_MS). */
export function useRetryBusy(onRetry: () => void | Promise<unknown>): { busy: boolean; run: () => void } {
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const going = useRef(false);
  useEffect(() => () => void (live.current = false), []);
  const run = useCallback(() => {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    const floor = sleep(RETRY_MIN_MS);
    Promise.allSettled([Promise.resolve().then(onRetry), floor]).then(() => {
      going.current = false;
      if (live.current) setBusy(false);
    });
  }, [onRetry]);
  return { busy, run };
}
