/** Renews federated sign-ins for saved computers on a timer. */
import type { AgentClient } from '../../core/api/agentClient';
import type { Host } from '../../core/models/host';
import { log } from '../../core/log';
import { loginWithAccountServer, type PairingDeps } from './pairingService';

/** Interval between renewals: 8 minutes. */
export const RENEW_EVERY_MS = 8 * 60_000;
/** A failed renewal is retried this soon. */
export const RETRY_MS = 30_000;

export type Timers = {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
};

const defaultTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Calls renew every RENEW_EVERY_MS, retrying after RETRY_MS on failure. Stops when renew resolves to false. Returns a function that stops it immediately.
 */
export function keepRenewed(renew: () => Promise<boolean>, timers: Timers = defaultTimers): () => void {
  let handle: unknown;
  let stopped = false;
  const arm = (ms: number) => {
    if (!stopped) handle = timers.set(tick, ms);
  };
  const tick = () => {
    Promise.resolve()
      .then(renew)
      .then(
        (again) => {
          if (again) arm(RENEW_EVERY_MS);
          else stopped = true;
        },
        (e) => {
          log.warn('federated renewal failed, retrying', e);
          arm(RETRY_MS);
        },
      );
  };
  arm(RENEW_EVERY_MS);
  return () => {
    stopped = true;
    timers.clear(handle);
  };
}

export type RenewDeps = {
  pairing: PairingDeps;
  /** Returns a client for a saved computer. */
  clientFor: (host: Host) => Promise<AgentClient>;
};

/** Renews the federated sign-in of one member; resolves false when it or its account server is no longer saved. */
export async function renewMember(d: RenewDeps, memberId: string): Promise<boolean> {
  const hosts = await d.pairing.store.listHosts();
  const member = hosts.find((h) => h.id === memberId);
  if (!member?.signedInVia) return false;
  const account = hosts.find((h) => h.id === member.signedInVia);
  if (!account) return false;
  const pin = await d.pairing.store.getPin(member.id);
  if (!pin) return false;
  // A renewal runs on a timer, so it must not change which computer the user has selected.
  const pairing = { ...d.pairing, selectHost: undefined };
  await loginWithAccountServer(pairing, { address: member.address, fingerprint: pin }, await d.clientFor(account), account.id);
  return true;
}

let activeTimers: Timers = defaultTimers;
/** Sets the timers new renewals are armed with; tests use it to run renewals without real time. */
export function setRenewalTimers(timers: Timers): void {
  activeTimers = timers;
}

const running = new Map<string, () => void>();

/**
 * Starts renewals for hosts with a federated sign-in and stops those without one. Hosts already renewed keep their timer.
 */
export async function syncFederatedRenewals(d: RenewDeps): Promise<void> {
  const hosts = await d.pairing.store.listHosts();
  const wanted = new Set(hosts.filter((h) => h.signedInVia).map((h) => h.id));
  for (const [id, stop] of running) {
    if (!wanted.has(id)) {
      stop();
      running.delete(id);
    }
  }
  for (const id of wanted) {
    if (running.has(id)) continue;
    running.set(id, keepRenewed(() => renewMember(d, id), activeTimers));
  }
}

/** Stops all running renewals. */
export function stopAllRenewals(): void {
  for (const stop of running.values()) stop();
  running.clear();
}
