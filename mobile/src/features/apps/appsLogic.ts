import { AgentApiError } from '../../core/api/agentClient';
import type { HostApp, HostAppProcess } from '../../core/api/models';
import type { StringKey } from '../../i18n';
import { t } from '../../i18n';

/** Case-insensitive match on name or description. */
export function filterApps(apps: HostApp[], query: string): HostApp[] {
  const q = query.trim().toLowerCase();
  if (q === '') return apps;
  return apps.filter((a) => a.name.toLowerCase().includes(q) || (a.description?.toLowerCase().includes(q) ?? false));
}

export function platformKey(platform: string): StringKey {
  switch (platform) {
    case 'windows':
      return 'hostAppsPlatformWindows';
    case 'linux':
      return 'hostAppsPlatformLinux';
    case 'darwin':
      return 'hostAppsPlatformMacOS';
    default:
      return 'hostAppsPlatformUnknown';
  }
}

/** Every tile icon; the agent's hint is accepted only when it is one of these. */
const ICON_KEYS = ['browser', 'code', 'office', 'media', 'terminal', 'system', 'monitor'] as const;
export type IconKey = (typeof ICON_KEYS)[number];

/** The agent's icon hint goes through an allowlist; anything else is the generic monitor. */
export function safeIcon(icon: string | undefined): IconKey {
  return icon !== undefined && (ICON_KEYS as readonly string[]).includes(icon) ? (icon as IconKey) : 'monitor';
}

/** The app is no longer on the agent's allowlist: say so and reload the catalog. */
function notAllowedFailure(error: AgentApiError): { key: StringKey; refresh: boolean } | undefined {
  return error.code === 'APP_NOT_ALLOWED' ? { key: 'hostAppNotAllowed', refresh: true } : undefined;
}

/** Why a launch failed, and whether the catalog should be reloaded because the entry is stale. */
export function launchFailure(error: unknown): { key: StringKey; refresh: boolean; waitSeconds?: number } {
  if (!(error instanceof AgentApiError)) return { key: 'hostAppLaunchFailed', refresh: false };
  const notAllowed = notAllowedFailure(error);
  if (notAllowed) return notAllowed;
  const wait = error.retryAfterSeconds;
  if (error.statusCode === 403) return { key: 'hostAppsLaunchDenied', refresh: false };
  switch (error.code) {
    case 'APP_NOT_LAUNCHABLE':
      return { key: 'hostAppCannotRun', refresh: false };
    case 'APP_LAUNCH_BUSY':
      return wait ? { key: 'hostAppLaunchBusyWait', refresh: false, waitSeconds: wait } : { key: 'hostAppLaunchBusy', refresh: false };
    case 'APP_LAUNCH_RATE_LIMITED':
      return wait ? { key: 'hostAppLaunchRateLimitedWait', refresh: false, waitSeconds: wait } : { key: 'hostAppLaunchRateLimited', refresh: false };
    case 'NO_INTERACTIVE_SESSION':
      return { key: 'hostAppNoInteractiveSession', refresh: false };
    case 'APP_LAUNCH_UNAVAILABLE':
      return { key: 'hostAppLauncherUnavailable', refresh: false };
    case 'APP_NOT_FOUND':
      return { key: 'hostAppNoLongerAvailable', refresh: true };
    case 'BAD_APP_ID':
      return { key: 'hostAppInvalidEntry', refresh: true };
    case 'APP_CATALOG_UNSUPPORTED':
      return { key: 'hostAppsUnsupported', refresh: false };
    default:
      return { key: 'hostAppLaunchFailed', refresh: false };
  }
}

/** How long a polite close may take before the row offers a force kill. */
export const FORCE_KILL_AFTER_MS = 5000;

/** How long after the computer accepted a launch the app may take to show as running before we say it did not open. */
export const LAUNCH_CONFIRM_TIMEOUT_MS = 10000;

/** Where a launch stands: the agent accepted it at `sentAt`; "open" once the app is listed as running, "timeout" if it never was. */
export function launchOutcome(sentAt: number, now: number, running: boolean): 'starting' | 'open' | 'timeout' {
  if (running) return 'open';
  return now - sentAt >= LAUNCH_CONFIRM_TIMEOUT_MS ? 'timeout' : 'starting';
}

/** The processes an app currently has (none when it is not running). */
export const runningProcesses = (app: HostApp): HostAppProcess[] => app.processes ?? [];

export type KillPhase = 'kill' | 'closing' | 'force';

/**
 * What a process row's button shows. `sentAt` is when a close request was last sent for it (undefined: none yet): the
 * row says "closing" for [FORCE_KILL_AFTER_MS] after that, and offers a force kill if the process is still listed then.
 */
export function killPhase(sentAt: number | undefined, now: number): KillPhase {
  if (sentAt === undefined) return 'kill';
  return now - sentAt >= FORCE_KILL_AFTER_MS ? 'force' : 'closing';
}

/** Drops close requests for processes that are no longer listed, returning the same map when nothing changed. */
export function pruneKills(kills: ReadonlyMap<string, number>, apps: readonly HostApp[]): ReadonlyMap<string, number> {
  if (kills.size === 0) return kills;
  const live = new Set(apps.flatMap((a) => runningProcesses(a).map((p) => p.id)));
  const kept = [...kills].filter(([id]) => live.has(id));
  return kept.length === kills.size ? kills : new Map(kept);
}

/** Why a close request failed, and whether the list should be reloaded because the process is already gone. */
export function killFailure(error: unknown): { key: StringKey; refresh: boolean; waitSeconds?: number } {
  if (error instanceof AgentApiError) {
    if (error.statusCode === 403 && error.code === 'READ_ONLY') return { key: 'hostAppKillReadOnly', refresh: false };
    const notAllowed = notAllowedFailure(error);
    if (notAllowed) return notAllowed;
    if (error.statusCode === 403) return { key: 'hostAppsLaunchDenied', refresh: false };
    if (error.statusCode === 404) return { key: 'hostAppProcessGone', refresh: true };
    if (error.statusCode === 429) {
      return error.retryAfterSeconds ? { key: 'hostAppKillRateLimitedWait', refresh: false, waitSeconds: error.retryAfterSeconds } : { key: 'hostAppKillRateLimited', refresh: false };
    }
  }
  return { key: 'hostAppKillFailed', refresh: false };
}

/**
 * Reacts to the agent's change hints: an "apps" event, or a reconnect (the first "hello" only opens the stream and the
 * initial load covers it) triggers one refetch. Other kinds are ignored.
 */
export function appsEventHandler(refetch: () => void): (kind: string) => void {
  let first = true;
  return (kind) => {
    if (kind === 'hello') {
      if (first) first = false;
      else refetch();
      return;
    }
    if (kind === 'apps') refetch();
  };
}

/** The tile icon: the agent's icon hint when it is one we draw, else one chosen from the app's category, else the generic monitor. */
export function appIconKey(app: Pick<HostApp, 'icon' | 'category'>): IconKey {
  const hinted = safeIcon(app.icon);
  if (hinted !== 'monitor') return hinted;
  switch (app.category) {
    case 'Development':
      return 'code';
    case 'Internet':
      return 'browser';
    case 'Office':
      return 'office';
    case 'Media':
    case 'Graphics':
    case 'Games':
      return 'media';
    case 'System':
    case 'Utilities':
      return 'system';
    default:
      return 'monitor';
  }
}

/** Second line of an app row: its description, else "Category · ready" (ready means it can be started now). */
export function appMeta(app: Pick<HostApp, 'description' | 'category' | 'launchable'>, launchAllowed: boolean): string | undefined {
  if (app.description) return app.description;
  if (!app.launchable) return app.category ? `${app.category} · ${t('appsLaunchUnsupported')}` : t('appsLaunchUnsupported');
  return [app.category, launchAllowed ? t('appsReady') : undefined].filter(Boolean).join(' · ') || undefined;
}

/** Apps that were running in the previous listing and no longer are, except those this phone asked to close: the computer's user closed them. */
export function closedOnComputer(prevRunning: ReadonlySet<string> | null, apps: readonly HostApp[], phoneClosed: ReadonlySet<string>): HostApp[] {
  if (!prevRunning) return [];
  return apps.filter((a) => prevRunning.has(a.id) && a.running !== true && !phoneClosed.has(a.id));
}

/** A Run tap this soon after the phone asked to close the app is a double-tap on the button that just flipped to Run: ignore it. */
export const RELAUNCH_GUARD_MS = 2000;
export const launchSuppressed = (lastKillAt: number | undefined, now: number): boolean => lastKillAt !== undefined && now - lastKillAt < RELAUNCH_GUARD_MS;

/** Whole seconds left until `until` (a wall-clock ms deadline), rounded up; 0 when there is none or it has passed. */
export const cooldownSeconds = (until: number | undefined, now: number): number => (until === undefined ? 0 : Math.max(0, Math.ceil((until - now) / 1000)));

/** Seconds the agent asked us to wait before reading the app list again (a rate-limited catalog answer), else null. */
export function catalogWait(error: unknown): number | null {
  return error instanceof AgentApiError && error.code === 'APP_CATALOG_RATE_LIMITED' && error.retryAfterSeconds ? error.retryAfterSeconds : null;
}

/** Wall-clock milliseconds: the one way the apps screen and its logic read the clock. */
export const nowMs = (): number => Date.now();
