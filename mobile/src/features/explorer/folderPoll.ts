/** How often the open folder is read again to pick up files added on the computer, or a revoked phone (the agent announces only changes it made itself). */
export const FOLDER_POLL_MS = 10_000;

type Timers = { set(fn: () => void, ms: number): unknown; clear(id: unknown): void };
const realTimers: Timers = { set: (fn, ms) => setInterval(fn, ms), clear: (id) => clearInterval(id as ReturnType<typeof setInterval>) };

/**
 * Calls [refresh] every [ms] while [isActive] says the app is in the foreground; returns the stop function.
 * A refresh still running is not stacked on: the next tick is skipped.
 */
export function startFolderPoll(refresh: () => Promise<void>, isActive: () => boolean, ms = FOLDER_POLL_MS, timers: Timers = realTimers): () => void {
  let running = false;
  const id = timers.set(() => {
    if (running || !isActive()) return;
    running = true;
    void refresh().finally(() => {
      running = false;
    });
  }, ms);
  return () => timers.clear(id);
}
