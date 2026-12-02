import { sleep } from './sleep';

/** Busy (429) retries per request before the error is thrown. */
export const MAX_BUSY_RETRIES = 3;
const BUSY_RETRY_STEP_MS = 200;
const BUSY_RETRY_AFTER_MIN_S = 1;
const BUSY_RETRY_AFTER_MAX_S = 2;

/** Delay before retry `attempt` after a 429: Retry-After clamped to 1..2 s, else 200 ms times the attempt. */
export function busyDelayMs(attempt: number, retryAfterSeconds: number | null): number {
  return retryAfterSeconds == null ? BUSY_RETRY_STEP_MS * attempt : Math.min(Math.max(retryAfterSeconds, BUSY_RETRY_AFTER_MIN_S), BUSY_RETRY_AFTER_MAX_S) * 1000;
}

/**
 * Calls [send] and, while the host answers busy (429), waits as it asked and calls again, up to MAX_BUSY_RETRIES
 * more times; returns the last answer. Returns null when [signal] is aborted before a call.
 */
export async function retryWhileBusy<R extends { status: number; retryAfter: number | null }>(signal: { readonly aborted: boolean }, send: () => Promise<R>): Promise<R | null> {
  for (let attempt = 1; ; attempt++) {
    if (signal.aborted) return null;
    const r = await send();
    if (r.status !== 429 || attempt > MAX_BUSY_RETRIES) return r;
    await sleep(busyDelayMs(attempt, r.retryAfter));
  }
}
