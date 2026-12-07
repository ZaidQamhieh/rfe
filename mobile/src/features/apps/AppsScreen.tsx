import { Image } from 'expo-image';
import { Stack } from 'expo-router';
import { RefreshCw, SearchX } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, View } from 'react-native';

import { AgentApiError } from '../../core/api/agentClient';
import type { HostApp, HostAppCatalog, HostAppProcess } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { AppBarIconButton, Button, CardRow, Emoji, ErrorRetry, HintCard, Row, SearchBar, SectionLabel, StatePage, Text, useDialogs, useToast } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { clientForHost } from '../../services';
import { useHostById } from '../hosts/useHostById';
import { humanizeError } from '../../core/humanizeError';
import { appIcons, type AppIcon } from './appIcons';
import { FORCE_KILL_AFTER_MS, catalogWait, closedOnComputer, cooldownSeconds, launchSuppressed, nowMs, appMeta, filterApps, killFailure, killPhase, launchFailure, launchOutcome, LAUNCH_CONFIRM_TIMEOUT_MS, pruneKills, runningProcesses } from './appsLogic';
import { useAppsEvents } from './useAppsEvents';

type Failure = { kind: 'denied' | 'unsupported' | 'error'; message: string };
type Load = { catalog: HostAppCatalog } | { failure: Failure };

/**
 * Apps the computer chose to expose for one paired host. Launch sends
 * only the server-issued id and the agent re-checks it; the list is what `view_apps` allows (a 403 is the not-allowed
 * state) and the Run buttons are what `launch_apps` allows (`launchAllowed` from the same response).
 */
export function AppsScreen({ hostId }: { hostId: string }) {
  const c = useScheme();
  const toast = useToast();
  const dialogs = useDialogs();
  const host = useHostById(hostId);
  const [catalog, setCatalog] = useState<HostAppCatalog | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [query, setQuery] = useState('');
  const [launching, setLaunching] = useState<ReadonlySet<string>>(new Set());
  // App id -> when the computer accepted its launch; the button keeps showing "Starting…" until the app is listed as running.
  const [opening, setOpening] = useState<ReadonlyMap<string, number>>(new Map());
  const [refreshing, setRefreshing] = useState(false);
  const prevRunning = useRef<ReadonlySet<string> | null>(null);
  const phoneClosed = useRef(new Set<string>());
  const lastKillAt = useRef(new Map<string, number>());
  // Wall-clock ms until which the agent asked this phone to wait, per limit; taps and polls in that time are answered locally.
  const cooldown = useRef({ launch: 0, kill: 0, catalog: 0 });
  // Process id -> when a close request was last sent for it; the row shows "Closing…", then "Force kill" if it is still listed.
  const [kills, setKills] = useState<ReadonlyMap<string, number>>(new Map());

  const fetchCatalog = useCallback(async (): Promise<Load> => {
    if (!host) return { failure: { kind: 'error', message: t('hostNoLongerPaired') } };
    try {
      return { catalog: await (await clientForHost(host)).listApps() };
    } catch (e) {
      if (e instanceof AgentApiError && e.statusCode === 403) return { failure: { kind: 'denied', message: '' } };
      const wait = catalogWait(e);
      if (wait !== null) {
        cooldown.current.catalog = nowMs() + wait * 1000;
        return { failure: { kind: 'error', message: t('hostAppsLoadRateLimited', { seconds: wait }) } };
      }
      if (e instanceof AgentApiError && e.code === 'APP_CATALOG_UNSUPPORTED') return { failure: { kind: 'unsupported', message: t('hostAppsUnsupported') } };
      return { failure: { kind: 'error', message: `${t('hostAppsLoadFailed')}\n${humanizeError(e)}` } };
    }
  }, [host]);
  const apply = useCallback((r: Load) => {
    if ('catalog' in r) {
      setCatalog(r.catalog);
      setFailure(null);
      setKills((k) => pruneKills(k, r.catalog.apps));
      // The computer's user closed an app: say so (apps this phone closed were already answered by its own button).
      for (const a of closedOnComputer(prevRunning.current, r.catalog.apps, phoneClosed.current)) {
        if (host) toast.info(t('hostAppClosedOnComputer', { appName: a.name, hostLabel: host.label }));
      }
      for (const a of r.catalog.apps) if (a.running !== true) phoneClosed.current.delete(a.id);
      prevRunning.current = new Set(r.catalog.apps.filter((a) => a.running === true).map((a) => a.id));
    } else {
      setFailure(r.failure);
    }
  }, [host, toast]);
  const refetch = useCallback(async () => apply(await fetchCatalog()), [apply, fetchCatalog]);
  // After a launch or kill, and on the agent's "apps" hint: reload the list in place. A failed quiet reload keeps what is shown.
  const quietRefetch = useCallback(async () => {
    if (cooldownSeconds(cooldown.current.catalog, nowMs()) > 0) return;
    const r = await fetchCatalog();
    if ('catalog' in r) apply(r);
  }, [apply, fetchCatalog]);
  useAppsEvents(host, () => void quietRefetch(), (e) => setFailure({ kind: 'error', message: `${t('hostAppsLoadFailed')}\n${humanizeError(e)}` }));
  useEffect(() => {
    if (host === undefined) return;
    let live = true;
    void fetchCatalog().then((r) => live && apply(r));
    return () => {
      live = false;
    };
  }, [apply, fetchCatalog, host]);

  // Confirm each accepted launch: toast once the app shows as running, or say it did not open after the timeout.
  useEffect(() => {
    if (opening.size === 0 || !catalog || !host) return;
    const now = nowMs();
    const done: string[] = [];
    let wait = LAUNCH_CONFIRM_TIMEOUT_MS;
    for (const [id, sentAt] of opening) {
      const app = catalog.apps.find((a) => a.id === id);
      const name = app?.name ?? id;
      const outcome = launchOutcome(sentAt, now, app?.running === true);
      // The list could not be read while the agent was rate limiting us: do not call that a failed launch yet.
      const blocked = cooldownSeconds(cooldown.current.catalog, now);
      if (outcome === 'timeout' && blocked > 0) {
        wait = Math.min(wait, blocked * 1000);
        continue;
      }
      if (outcome === 'open') toast.success(t('hostAppLaunchOpened', { appName: name, hostLabel: host.label }));
      else if (outcome === 'timeout') toast.error(t('hostAppLaunchNoWindow', { appName: name, hostLabel: host.label }));
      else wait = Math.min(wait, LAUNCH_CONFIRM_TIMEOUT_MS - (now - sentAt));
      if (outcome !== 'starting') done.push(id);
    }
    if (done.length > 0) {
      // Not cancelled by a newer catalog: a resolved launch must be dropped even if the app closes again at once.
      setTimeout(() => {
        setOpening((m) => {
          const next = new Map(m);
          done.forEach((id) => next.delete(id));
          return next;
        });
      }, 0);
      return;
    }
    const timer = setTimeout(() => setOpening((m) => new Map(m)), wait + 50);
    return () => clearTimeout(timer);
  }, [opening, catalog, host, toast]);

  // While a launch is unconfirmed, poll quickly instead of waiting for the agent's hint.
  useEffect(() => {
    if (opening.size === 0) return;
    const timer = setInterval(() => void quietRefetch(), 700);
    return () => clearInterval(timer);
  }, [opening.size, quietRefetch]);

  const reload = () => {
    setCatalog(null);
    setFailure(null);
    void refetch();
  };

  const launch = async (app: HostApp) => {
    if (launching.has(app.id) || !host || launchSuppressed(lastKillAt.current.get(app.id), nowMs())) return;
    const left = cooldownSeconds(cooldown.current.launch, nowMs());
    if (left > 0) {
      toast.error(t('hostAppLaunchRateLimitedWait', { seconds: left }));
      return;
    }
    setLaunching((s) => new Set(s).add(app.id));
    try {
      await (await clientForHost(host)).launchApp(app.id);
      toast.success(t('hostAppLaunchStarted', { appName: app.name, hostLabel: host.label }));
      setOpening((m) => new Map(m).set(app.id, nowMs()));
      void quietRefetch();
    } catch (e) {
      const f = launchFailure(e);
      if (f.waitSeconds) cooldown.current.launch = nowMs() + f.waitSeconds * 1000;
      toast.error(t(f.key, { appName: app.name, seconds: f.waitSeconds ?? 0 }));
      if (f.refresh) void refetch();
    } finally {
      setLaunching((s) => {
        const next = new Set(s);
        next.delete(app.id);
        return next;
      });
    }
  };

  /** False (with a "wait N seconds" toast) while the agent has asked this phone to hold off closing apps. */
  const killAllowed = () => {
    const left = cooldownSeconds(cooldown.current.kill, nowMs());
    if (left > 0) toast.error(t('hostAppKillRateLimitedWait', { seconds: left }));
    return left === 0;
  };

  /** Asks the computer to close one process; the row flips to "Closing…" at once and back if the request fails. */
  const kill = async (app: HostApp, proc: HostAppProcess, force: boolean) => {
    if (!host || !killAllowed()) return;
    setKills((k) => new Map(k).set(proc.id, nowMs()));
    phoneClosed.current.add(app.id);
    lastKillAt.current.set(app.id, nowMs());
    try {
      await (await clientForHost(host)).killAppProcess(app.id, proc.id, force);
      void quietRefetch();
    } catch (e) {
      setKills((k) => {
        const next = new Map(k);
        next.delete(proc.id);
        return next;
      });
      const f = killFailure(e);
      if (f.waitSeconds) cooldown.current.kill = nowMs() + f.waitSeconds * 1000;
      toast.error(t(f.key, { processName: proc.name, seconds: f.waitSeconds ?? 0 }));
      if (f.refresh) void refetch();
    }
  };

  /** Force-closes every process of the app in one request; the rows flip to "Closing…" and back if it fails. */
  const killAll = async (app: HostApp) => {
    if (!host || !killAllowed()) return;
    const procs = runningProcesses(app);
    phoneClosed.current.add(app.id);
    lastKillAt.current.set(app.id, nowMs());
    setKills((k) => new Map([...k, ...procs.map((p): [string, number] => [p.id, nowMs()])]));
    try {
      await (await clientForHost(host)).killApp(app.id, true);
      void quietRefetch();
    } catch (e) {
      setKills((k) => {
        const next = new Map(k);
        procs.forEach((p) => next.delete(p.id));
        return next;
      });
      const f = killFailure(e);
      if (f.waitSeconds) cooldown.current.kill = nowMs() + f.waitSeconds * 1000;
      toast.error(t(f.key, { processName: app.name, seconds: f.waitSeconds ?? 0 }));
      if (f.refresh) void refetch();
    }
  };

  const confirmClose = async (app: HostApp) => {
    if (!host) return;
    const yes = await dialogs.confirm({ title: t('hostAppCloseTitle', { appName: app.name }), description: t('hostAppCloseBody', { computer: host.label }), confirmLabel: t('hostAppKillButton'), cancelLabel: t('cancelButton'), destructive: true });
    if (yes) await killAll(app);
  };

  const state = (title: string, line?: string, off = false) => (
    <StatePage icon={<Emoji name="window" size={40} off={off} />} title={title} line={line}>
      {host ? <Button size="lg" label={t('retryButton')} onPress={reload} /> : null}
    </StatePage>
  );

  let body: React.ReactNode;
  if (host === null) {
    body = state(t('appsComputerNotFound'), t('hostNoLongerPaired'), true);
  } else if (failure?.kind === 'denied') {
    body = state(t('hostAppsAccessDeniedTitle'), undefined, true);
  } else if (failure) {
    body = <ErrorRetry message={failure.message} onRetry={reload} />;
  } else if (catalog === null) {
    body = (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.md2 }}>
        <ActivityIndicator color={c.primary} />
        <Text style={LumenType.meta} color={c.onSurfaceVariant}>{t('hostAppsLoading')}</Text>
      </View>
    );
  } else if (catalog.apps.length === 0) {
    body = state(t('hostAppsEmptyTitle'), t('hostAppsEmptyMessage'));
  } else {
    const shown = filterApps(catalog.apps, query);
    body = (
      <FlatList
        data={shown}
        keyExtractor={(a) => a.id}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            colors={[c.primary]}
            progressBackgroundColor={c.surfaceContainerHigh}
            onRefresh={async () => {
              setRefreshing(true);
              await refetch();
              setRefreshing(false);
            }}
          />
        }
        contentContainerStyle={{ paddingBottom: Spacing.lg }}
        ListHeaderComponent={
          <View style={{ gap: Spacing.sm, paddingHorizontal: Spacing.md, paddingTop: Spacing.sm, paddingBottom: Spacing.md2 }}>
            {catalog.launchAllowed ? null : <HintCard kind="warning" text={t('hostAppsLaunchPermissionOffHint')} />}
            <SearchBar value={query} onChange={setQuery} placeholder={t('hostAppsSearchHint')} />
            <SectionLabel title={query.trim() === '' ? t('hostAppsCount', { count: catalog.apps.length }) : t('hostAppsMatches', { count: shown.length })} />
          </View>
        }
        ListEmptyComponent={
          <View style={{ alignItems: 'center', gap: 6, padding: Spacing.lg }}>
            <SearchX size={32} color={c.onSurfaceVariant} />
            <Text style={LumenType.rowTitle}>{t('hostAppsNoMatchesTitle')}</Text>
            <Text style={LumenType.meta} color={c.onSurfaceVariant}>{t('hostAppsNoMatchesMessage')}</Text>
          </View>
        }
        renderItem={({ item, index }) => <CardRow index={index} count={shown.length}><AppRow host={host} app={item} launching={launching.has(item.id) || opening.has(item.id)} launchAllowed={catalog.launchAllowed} kills={kills} onRun={() => void launch(item)} onKill={(p, force) => void kill(item, p, force)} onKillAll={() => void confirmClose(item)} /></CardRow>}
      />
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: host ? t('hostAppsOnTitle', { computer: host.label }) : t('hostAppsTitle'),
          headerRight: () => (
            <AppBarIconButton label={t('hostAppsRefreshTooltip')} onPress={reload}>
              <RefreshCw size={20} color={c.onSurfaceVariant} />
            </AppBarIconButton>
          ),
        }}
      />
      {body}
    </View>
  );
}

/** The app's real icon once fetched (null while loading or when it has none); the request is cancelled on unmount. */
function useAppIcon(host: Host | null | undefined, appId: string): AppIcon | null {
  const [icon, setIcon] = useState<AppIcon | null>(null);
  useEffect(() => {
    if (!host) return;
    let live = true;
    const req = appIcons.request(host, appId);
    req.promise.then(
      (i) => live && setIcon(i),
      () => undefined, // a failed fetch keeps the generic icon
    );
    return () => {
      live = false;
      req.cancel();
    };
  }, [host, appId]);
  return icon;
}

/** One app in the card: its real icon, name and meta, then Run or Kill; a running app with several processes lists them under it. */
function AppRow({ host, app, launching, launchAllowed, kills, onRun, onKill, onKillAll }: { host: Host | null | undefined; app: HostApp; launching: boolean; launchAllowed: boolean; kills: ReadonlyMap<string, number>; onRun: () => void; onKill: (p: HostAppProcess, force: boolean) => void; onKillAll: () => void }) {
  const canRun = launchAllowed && app.launchable;
  const icon = useAppIcon(host, app.id);
  const running = app.running === true;
  const processes = runningProcesses(app);
  const allClosing = processes.length > 0 && processes.every((p) => kills.has(p.id));
  const runLabel = launching ? t('hostAppStartingButton') : canRun ? t('hostAppRunButton') : t('hostAppOffButton');
  return (
    <View>
      <Row
        lead={icon ? <Image source={{ uri: icon.uri }} style={{ width: 40, height: 40 }} contentFit="contain" /> : <Emoji name="window" size={40} />}
        title={app.name}
        subtitle={appMeta(app, launchAllowed) || undefined}
        trailing={
          running ? (
            <Button kind="neutral" size="s" destructive label={allClosing ? t('hostAppClosingButton') : t('hostAppKillButton')} disabled={allClosing} onPress={onKillAll} />
          ) : (
            <Button kind="neutral" size="s" label={runLabel} disabled={!canRun || launching} busy={launching} onPress={onRun} />
          )
        }
      />
      {running && processes.length > 1 ? (
        <View style={{ paddingHorizontal: Spacing.md, paddingBottom: Spacing.sm }}>
          <Text muted style={LumenType.note} numberOfLines={1}>{t('hostAppProcessCount', { count: processes.length })}</Text>
          {processes.map((p) => (
            <ProcessRow key={p.id} proc={p} sentAt={kills.get(p.id)} onKill={onKill} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/**
 * One process in a running app's drawer: its name and a Kill button. After a close request the button reads "Closing…"
 * and, if the process is still listed once the grace period is over, becomes "Force kill". One timeout (no polling) flips it.
 */
function ProcessRow({ proc, sentAt, onKill }: { proc: HostAppProcess; sentAt: number | undefined; onKill: (p: HostAppProcess, force: boolean) => void }) {
  const [now, setNow] = useState(() => nowMs());
  useEffect(() => {
    if (sentAt === undefined) return;
    const id = setTimeout(() => setNow(nowMs()), Math.max(0, sentAt + FORCE_KILL_AFTER_MS - nowMs()));
    return () => clearTimeout(id);
  }, [sentAt]);
  const phase = killPhase(sentAt, now);
  const label = phase === 'closing' ? t('hostAppClosingButton') : phase === 'force' ? t('hostAppForceKillButton') : t('hostAppKillButton');
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.md2, minHeight: 48 }}>
      <Text style={[LumenType.meta, { flex: 1 }]} numberOfLines={1}>{proc.name}</Text>
      <Button kind="neutral" size="s" destructive label={label} disabled={phase === 'closing'} onPress={() => onKill(proc, phase === 'force')} />
    </View>
  );
}

