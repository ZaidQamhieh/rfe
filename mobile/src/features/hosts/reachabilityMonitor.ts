import { AppState, type NativeEventSubscription } from 'react-native';

import { AgentApiError, HTTP_UNAUTHORIZED } from '../../core/api/agentClient';
import { CertPinMismatch } from '../../core/api/pin';
import { ignoreError } from '../../core/log';
import { withDeadline } from '../../core/withDeadline';
import { routeAddresses, type Host } from '../../core/models/host';
import { widgetSet } from '../../core/native';
import { patchSnapshot, snapshotOf } from '../../core/reachability';
import { clientForHost, hostStore } from '../../services';
import { nextRefused, type AccessOutcome } from './accessState';
import { widgetSnapshot } from './widgetLogic';

// A computer that stops right after answering is noticed one interval plus one timeout later at the latest. The two
// must stay within 7000 ms together, and the timeout below the interval.
const PING_INTERVAL_MS = 3_500;
const PING_TIMEOUT_MS = 3_000;
const DRIVE_REFRESH_MS = 30_000;
const DRIVE_TIMEOUT_MS = 8_000;

type Watcher = { onHostLearned?: () => void };
type Monitor = {
  host: Host;
  watchers: Set<Watcher>;
  timer: ReturnType<typeof setTimeout> | undefined;
  inFlight: boolean;
  rerunForced: boolean;
  lastDrives: number;
};

const monitors = new Map<string, Monitor>();
let appState: NativeEventSubscription | null = null;
/** Counts moves to the background, so a check that was cut short by one can be told apart. */
let backgrounded = 0;

const inBackground = () => AppState.currentState === 'background';
const watched = () => [...monitors.values()].filter((m) => m.watchers.size > 0);

/** Keeps the previous object when a new answer says the same, so screens depending on it do not redo their work. */
const unchanged = <T,>(previous: T, next: T): T => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next);

/** Folds one drive-list result into the "this computer removed this phone" state, and saves it when it changed. */
function learnAccess(id: string, outcome: AccessOutcome) {
  const previous = snapshotOf(id).refused;
  const refused = nextRefused(previous, outcome);
  if (refused === previous) return;
  patchSnapshot(id, { refused });
  void hostStore.setRefused(id, refused).catch(ignoreError('remember refused state'));
}

/** Reads the drive list. /health needs no token, so a 401 here is the first sign the computer removed this phone. */
async function readDrives(h: Host, lanAnswered: boolean) {
  try {
    const client = await clientForHost(h, lanAnswered, DRIVE_TIMEOUT_MS);
    const drives = await client.drives();
    patchSnapshot(h.id, { drives: unchanged(snapshotOf(h.id).drives, drives) });
    learnAccess(h.id, 'accepted');
    const widget = widgetSnapshot(h.label, drives);
    if (widget) void widgetSet(widget.title, widget.detail, widget.percent).catch(ignoreError('storage widget'));
  } catch (e) {
    patchSnapshot(h.id, { drives: [] });
    learnAccess(h.id, e instanceof AgentApiError && e.statusCode === HTTP_UNAUTHORIZED ? 'unauthorized' : 'error');
  }
}

/** Saves a Tailscale address or network-card address the computer reported and tells the watchers. */
async function learnAddresses(m: Monitor, h: Host, tailscale: string | undefined, mac: string | undefined) {
  const learned = {
    ...(tailscale && tailscale !== h.tailscaleAddress && tailscale !== h.address ? { tailscaleAddress: tailscale } : {}),
    ...(mac && mac !== h.macAddress ? { macAddress: mac } : {}),
  };
  if (Object.keys(learned).length === 0) return;
  // Only the learned fields, and only if the host is still listed: a label or address edited (or the host forgotten)
  // while this check was in flight must not be reverted or brought back.
  if (!(await hostStore.patchHost(h.id, learned))) return;
  m.host = { ...m.host, ...learned };
  new Set([...m.watchers].map((w) => w.onHostLearned)).forEach((notify) => notify?.());
}

/**
 * Asks one computer for /health and publishes the answer. Only one check per computer runs at a time; the next one is
 * timed from the start of this one. A forced check (new watcher, return to the app, user refresh) also reads the drives.
 */
async function check(m: Monitor, forced: boolean) {
  if (m.inFlight) {
    // A forced check must not be lost to one already running.
    if (forced) m.rerunForced = true;
    return;
  }
  clearTimeout(m.timer);
  m.inFlight = true;
  const h = m.host;
  const startedAt = Date.now();
  const epoch = backgrounded;
  // A request that arrived while this check ran gets its own check next, so it is still being answered.
  const settled = () => ({ checking: false, ...(m.rerunForced ? {} : { rechecking: false }) });
  try {
    // Each address gets its share of the timeout, so a dead first address still leaves time for the next.
    const perAddress = Math.floor(PING_TIMEOUT_MS / Math.max(1, routeAddresses(h).length));
    const { client, health } = await withDeadline(
      (async () => {
        const c = await clientForHost(h, true, perAddress);
        return { client: c, health: await c.health() };
      })(),
      PING_TIMEOUT_MS,
    );
    const now = new Date();
    const before = snapshotOf(h.id);
    patchSnapshot(h.id, { ...settled(), checkedAt: now, health: unchanged(before.health, health), untrusted: false, activeAddress: client.activeAddress, lastSeen: now });
    void learnAddresses(m, h, health.tailscaleAddress, health.macAddress).catch(ignoreError('remember learned addresses'));
    if (forced || !before.health || now.getTime() - m.lastDrives >= DRIVE_REFRESH_MS) {
      m.lastDrives = now.getTime();
      void readDrives(h, client.activeAddress === h.address);
    }
  } catch (e) {
    // A check cut short by leaving the app says nothing about the computer. Not answering says nothing about the
    // login either: a computer known to have removed this phone stays marked.
    if (epoch === backgrounded) patchSnapshot(h.id, { ...settled(), checkedAt: new Date(), health: null, untrusted: e instanceof CertPinMismatch });
  } finally {
    m.inFlight = false;
    const rerun = m.rerunForced;
    m.rerunForced = false;
    if (m.watchers.size > 0 && !inBackground()) {
      if (rerun) void check(m, true);
      else m.timer = setTimeout(() => void check(m, false), Math.max(0, startedAt + PING_INTERVAL_MS - Date.now()));
    } else if (rerun) {
      // The requested check will not run now, so there is nothing left to wait for.
      patchSnapshot(h.id, { rechecking: false });
    }
  }
}

/** Stops every timer in the background and checks every watched computer at once on return. */
function onAppState() {
  if (inBackground()) {
    backgrounded += 1;
    watched().forEach((m) => clearTimeout(m.timer));
  } else if (AppState.currentState === 'active') {
    watched().forEach((m) => void check(m, true));
  }
}

/** Shows what earlier sessions saved (last contact, removed access) until a check answers. */
function restoreSaved(id: string) {
  void hostStore.getLastSeen(id).then((d) => {
    if (d && !snapshotOf(id).lastSeen) patchSnapshot(id, { lastSeen: d });
  }, ignoreError('read last seen'));
  void hostStore.getRefused(id).then((refused) => {
    if (refused) patchSnapshot(id, { refused });
  }, ignoreError('read refused state'));
}

/** The record kept for one computer: created on first use, and always handed the latest host details. */
function monitorFor(host: Host): Monitor {
  let m = monitors.get(host.id);
  if (!m) {
    m = { host, watchers: new Set(), timer: undefined, inFlight: false, rerunForced: false, lastDrives: 0 };
    monitors.set(host.id, m);
    restoreSaved(host.id);
  }
  m.host = host;
  return m;
}

/**
 * Keeps [host] checked while at least one watcher exists and the app is in the foreground; results land in the shared
 * reachability store. Returns the function that stops watching.
 */
export function watchHost(host: Host, onHostLearned?: () => void): () => void {
  const m = monitorFor(host);
  const watcher: Watcher = { onHostLearned };
  m.watchers.add(watcher);
  appState ??= AppState.addEventListener('change', onAppState);
  void check(m, true);
  return () => {
    m.watchers.delete(watcher);
    if (m.watchers.size > 0) return;
    clearTimeout(m.timer);
    if (watched().length === 0) {
      appState?.remove();
      appState = null;
    }
  };
}

/** Hands an edited host record (new label or address) to the checks already running for it. */
export function updateWatchedHost(host: Host) {
  const m = monitors.get(host.id);
  if (m) m.host = host;
}

/** A check the user asked for: marked "rechecking" until it answers, with the previous answer left in place. */
export function refreshHost(host: Host) {
  const m = monitorFor(host);
  patchSnapshot(host.id, { rechecking: true });
  void check(m, true);
}
