import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { transfers } from '../../core/native';
import { useTransfers } from '../hosts/useTransfers';
import { AUTO_RETRY_DELAYS_MS, AUTO_RETRY_TICK_MS, resetAutoRetry, resumeOnReturn, resumeQuietly, scheduleAutoRetries, type AutoRetryTracks } from './autoRetry';
import { watchForReturn } from './computerReturn';
import { isAutoRetryable } from './transferLogic';

// One store for the whole app: the attempts used survive screen changes, and only this hook resumes transfers on its own.
let tracks: AutoRetryTracks = new Map();

/** The owner tapped Retry on [id]: its automatic attempts start again. */
export function restartAutoRetry(id: string): void {
  tracks = resetAutoRetry(tracks, [id]);
}

/** True while [id] still has automatic attempts left (a transfer not seen yet has all of them). */
export const hasAutoRetryLeft = (id: string): boolean => (tracks.get(id)?.attempts ?? 0) < AUTO_RETRY_DELAYS_MS.length;

/**
 * Resumes dropped transfers on their own, whichever screen is open and while the app is in the foreground: at once when
 * their computer comes back online, and otherwise a bounded number of timed attempts (see autoRetry.ts). Mount once, at the root.
 */
export function useAutoRetry(): void {
  const items = useTransfers();
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setForeground(s === 'active'));
    return () => sub.remove();
  }, []);
  // The return of a computer is reported between renders, so it reads the newest list from here.
  const latest = useRef(items);
  useEffect(() => {
    latest.current = items;
  }, [items]);
  // One string, so progress updates do not restart the watching: only a change in who is waiting does.
  const waitingHosts = JSON.stringify([...new Set((items ?? []).filter(isAutoRetryable).map((r) => r.hostId))].sort());
  useEffect(() => {
    const hostIds = JSON.parse(waitingHosts) as string[];
    if (!foreground || hostIds.length === 0) return;
    return watchForReturn(hostIds, (hostId) => {
      const step = resumeOnReturn(latest.current ?? [], tracks, hostId);
      tracks = step.tracks;
      void resumeQuietly(step.resume, (id) => transfers.resume(id));
    });
  }, [waitingHosts, foreground]);
  useEffect(() => {
    if (!foreground || items === null) return;
    const check = () => {
      const step = scheduleAutoRetries(items, tracks, Date.now(), true);
      tracks = step.tracks;
      void resumeQuietly(step.resume, (id) => transfers.resume(id));
    };
    check();
    const timer = setInterval(check, AUTO_RETRY_TICK_MS);
    return () => clearInterval(timer);
  }, [items, foreground]);
}
