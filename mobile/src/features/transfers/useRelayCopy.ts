import { useCallback, useEffect, useRef } from 'react';

import { ignoreError } from '../../core/log';
import { useTransfers } from '../hosts/useTransfers';
import { discardRelayStaging, finishRelay, readRelayState, updateRelayJobs } from './relayCopy';
import { planRelay } from './relayPlan';

const TICK_MS = 4000;

/** Starts the upload half of every phone-relayed copy whose download has finished. Mount once, at the root. */
export function useRelayCopy(): void {
  // A change in the transfers is only the cue to look again; the plan reads the list itself (see below).
  const items = useTransfers();
  const busy = useRef(false);
  const tick = useCallback(() => {
    const run = async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        const { jobs, records } = await readRelayState();
        if (jobs.length === 0) return;
        const step = planRelay(jobs, records);
        const done = new Set(step.drop);
        // A download the user cancelled or cleared leaves its file behind; no upload will take it.
        for (const id of step.drop) discardRelayStaging(id, records.filter((r) => r.id !== id));
        for (const s of step.start) {
          try {
            await finishRelay(s.job, s.localPath);
            done.add(s.job.downloadId);
          } catch (e) {
            ignoreError('relay copy: finish')(e);
            // Keep the job: the next tick tries again.
          }
        }
        if (done.size > 0) await updateRelayJobs((current) => current.filter((j) => !done.has(j.downloadId)));
      } finally {
        busy.current = false;
      }
    };
    void run().catch(ignoreError('relay copy: tick'));
  }, []);
  // The interval is set once; a change in the transfers runs one tick now and does not restart it.
  useEffect(() => {
    tick();
    const timer = setInterval(tick, TICK_MS);
    return () => clearInterval(timer);
  }, [tick]);
  useEffect(() => {
    if (items !== null) tick();
  }, [items, tick]);
}
