import { AgentApiError, retryAfterSeconds } from '../../core/api/agentClient';
import { parseHostAppCatalog } from '../../core/api/models';
import { cooldownSeconds, catalogWait, launchFailure, RELAUNCH_GUARD_MS, launchSuppressed, closedOnComputer, FORCE_KILL_AFTER_MS, LAUNCH_CONFIRM_TIMEOUT_MS, appsEventHandler, killFailure, launchOutcome, killPhase, pruneKills, runningProcesses } from './appsLogic';

describe('kill phase of one process row', () => {
  it('is "kill" until a kill was sent, "closing" for the grace period, then "force"', () => {
    expect(killPhase(undefined, 1_000)).toBe('kill');
    expect(killPhase(1_000, 1_000)).toBe('closing');
    expect(killPhase(1_000, 1_000 + FORCE_KILL_AFTER_MS - 1)).toBe('closing');
    expect(killPhase(1_000, 1_000 + FORCE_KILL_AFTER_MS)).toBe('force');
  });

  it('forgets kills for processes that are no longer listed', () => {
    const kills = new Map([['proc_a', 1], ['proc_b', 2]]);
    const apps = [{ id: 'x', name: 'X', launchable: true, running: true, processes: [{ id: 'proc_b', name: 'x' }] }];
    expect([...pruneKills(kills, apps)]).toEqual([['proc_b', 2]]);
    expect(pruneKills(new Map(), apps).size).toBe(0);
  });

  it('keeps the same map when nothing was pruned', () => {
    const kills = new Map([['proc_b', 2]]);
    const apps = [{ id: 'x', name: 'X', launchable: true, running: true, processes: [{ id: 'proc_b', name: 'x' }] }];
    expect(pruneKills(kills, apps)).toBe(kills);
  });

  it('lists no processes for an app that is not running', () => {
    expect(runningProcesses({ id: 'x', name: 'X', launchable: true })).toEqual([]);
    expect(runningProcesses({ id: 'x', name: 'X', launchable: true, running: true, processes: [{ id: 'p', name: 'n' }] })).toEqual([{ id: 'p', name: 'n' }]);
  });
});

describe('launch outcome', () => {
  it('waits for the app to show as running, then reports open or not opened', () => {
    expect(launchOutcome(1_000, 1_500, false)).toBe('starting');
    expect(launchOutcome(1_000, 1_500, true)).toBe('open');
    expect(launchOutcome(1_000, 1_000 + LAUNCH_CONFIRM_TIMEOUT_MS, false)).toBe('timeout');
    expect(launchOutcome(1_000, 1_000 + LAUNCH_CONFIRM_TIMEOUT_MS, true)).toBe('open');
  });
});

describe('kill failures', () => {
  it('maps denied, gone and other errors', () => {
    expect(killFailure(new AgentApiError(403, 'CAPABILITY_DENIED', 'x'))).toEqual({ key: 'hostAppsLaunchDenied', refresh: false });
    expect(killFailure(new AgentApiError(403, 'READ_ONLY', 'x'))).toEqual({ key: 'hostAppKillReadOnly', refresh: false });
    expect(killFailure(new AgentApiError(404, 'NOT_AVAILABLE', 'x'))).toEqual({ key: 'hostAppProcessGone', refresh: true });
    expect(killFailure(new AgentApiError(429, 'RATE_LIMITED', 'x'))).toEqual({ key: 'hostAppKillRateLimited', refresh: false });
    expect(killFailure(new AgentApiError(500, 'WHATEVER', 'x'))).toEqual({ key: 'hostAppKillFailed', refresh: false });
    expect(killFailure(new Error('boom')).key).toBe('hostAppKillFailed');
  });
});

describe('catalog running state', () => {
  it('parses running and processes, dropping malformed process entries', () => {
    const c = parseHostAppCatalog({
      platform: 'linux',
      apps: [
        { id: 'a', name: 'Firefox', running: true, processes: [{ id: 'proc_1', name: 'firefox' }, { id: '', name: 'bad' }, { name: 'noid' }, 'junk'] },
        { id: 'b', name: 'Gimp', running: false },
        { id: 'c', name: 'Old agent' },
      ],
    });
    expect(c.apps[0].running).toBe(true);
    expect(c.apps[0].processes).toEqual([{ id: 'proc_1', name: 'firefox' }]);
    expect(c.apps[1].running).toBe(false);
    expect(c.apps[1].processes).toBeUndefined();
    expect(c.apps[2].running).toBeUndefined();
  });
});

describe('apps event handler', () => {
  it('refetches on an apps event and on a reconnect, not on the first hello or other kinds', () => {
    const refetch = jest.fn();
    const on = appsEventHandler(refetch);
    on('hello');
    on('files');
    on('transfers');
    expect(refetch).not.toHaveBeenCalled();
    on('apps');
    expect(refetch).toHaveBeenCalledTimes(1);
    on('hello');
    expect(refetch).toHaveBeenCalledTimes(2);
  });
});

describe('closedOnComputer', () => {
  const app = (id: string, running: boolean) => ({ id, name: id.toUpperCase(), running }) as never;
  it('lists apps that were running and no longer are, except those this phone closed', () => {
    const apps = [app('a', false), app('b', false), app('c', true), app('d', false)];
    expect(closedOnComputer(new Set(['a', 'b', 'c']), apps, new Set(['b'])).map((x) => x.id)).toEqual(['a']);
  });
  it('is empty on the first listing and for apps that vanished from the catalog', () => {
    expect(closedOnComputer(null, [app('a', false)], new Set())).toEqual([]);
    expect(closedOnComputer(new Set(['gone']), [app('a', false)], new Set())).toEqual([]);
  });
});

describe('launchSuppressed', () => {
  it('ignores a Run tap right after this phone asked to close the app', () => {
    expect(launchSuppressed(undefined, 5_000)).toBe(false);
    expect(launchSuppressed(5_000, 5_000 + RELAUNCH_GUARD_MS - 1)).toBe(true);
    expect(launchSuppressed(5_000, 5_000 + RELAUNCH_GUARD_MS)).toBe(false);
  });
});

describe('app allowlist', () => {
  it('says the owner has not allowed the app, and refreshes the list', () => {
    const err = new AgentApiError(403, 'APP_NOT_ALLOWED', 'x');
    expect(launchFailure(err)).toEqual({ key: 'hostAppNotAllowed', refresh: true });
    expect(killFailure(err)).toEqual({ key: 'hostAppNotAllowed', refresh: true });
  });
});

describe('Retry-After', () => {
  it('reads whole seconds from the header in any case, ignoring bad values', () => {
    expect(retryAfterSeconds({ 'Retry-After': '12' })).toBe(12);
    expect(retryAfterSeconds({ 'retry-after': '3' })).toBe(3);
    expect(retryAfterSeconds({ 'Retry-After': '99999' })).toBe(3600);
    expect(retryAfterSeconds({ 'Retry-After': '0' })).toBeUndefined();
    expect(retryAfterSeconds({ 'Retry-After': 'soon' })).toBeUndefined();
    expect(retryAfterSeconds({})).toBeUndefined();
    expect(retryAfterSeconds(undefined)).toBeUndefined();
  });

  it('turns a rate-limited or busy answer with a wait into the "wait N seconds" message', () => {
    expect(launchFailure(new AgentApiError(429, 'APP_LAUNCH_RATE_LIMITED', 'x', undefined, 20))).toEqual({ key: 'hostAppLaunchRateLimitedWait', refresh: false, waitSeconds: 20 });
    expect(launchFailure(new AgentApiError(409, 'APP_LAUNCH_BUSY', 'x', undefined, 2))).toEqual({ key: 'hostAppLaunchBusyWait', refresh: false, waitSeconds: 2 });
    expect(killFailure(new AgentApiError(429, 'APP_KILL_RATE_LIMITED', 'x', undefined, 9))).toEqual({ key: 'hostAppKillRateLimitedWait', refresh: false, waitSeconds: 9 });
  });

  it('falls back to the generic message when an older agent sends no wait', () => {
    expect(launchFailure(new AgentApiError(429, 'APP_LAUNCH_RATE_LIMITED', 'x')).key).toBe('hostAppLaunchRateLimited');
    expect(launchFailure(new AgentApiError(409, 'APP_LAUNCH_BUSY', 'x')).key).toBe('hostAppLaunchBusy');
    expect(killFailure(new AgentApiError(429, 'RATE_LIMITED', 'x')).key).toBe('hostAppKillRateLimited');
  });

  it('counts a cooldown down in whole seconds, rounded up, and ends at zero', () => {
    expect(cooldownSeconds(undefined, 1_000)).toBe(0);
    expect(cooldownSeconds(11_000, 1_000)).toBe(10);
    expect(cooldownSeconds(11_000, 10_100)).toBe(1);
    expect(cooldownSeconds(11_000, 11_000)).toBe(0);
    expect(cooldownSeconds(11_000, 20_000)).toBe(0);
  });

  it('reads the wait only from a rate-limited catalog answer', () => {
    expect(catalogWait(new AgentApiError(429, 'APP_CATALOG_RATE_LIMITED', 'x', undefined, 5))).toBe(5);
    expect(catalogWait(new AgentApiError(429, 'APP_CATALOG_RATE_LIMITED', 'x'))).toBeNull();
    expect(catalogWait(new AgentApiError(429, 'APP_LAUNCH_RATE_LIMITED', 'x', undefined, 5))).toBeNull();
    expect(catalogWait(new Error('x'))).toBeNull();
  });
});
