import { Image } from 'expo-image';
import { Stack, useRouter } from 'expo-router';
import { Code, FileText, Globe, Monitor, Play, RefreshCw, SearchX, Settings, ShieldAlert, Terminal, type LucideIcon } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, View } from 'react-native';

import { AgentApiError } from '../../core/api/agentClient';
import type { HostApp, HostAppCatalog, HostAppProcess } from '../../core/api/models';
import type { Host } from '../../core/models/host';
import { AppBarIconButton, Button, ErrorRetry, GroupedCard, HintCard, PageHead, Pressable, SearchBar, StatePill, Text, TopBar, useDialogs, useToast } from '../../design/components';
import { mix } from '../../design/color';
import { LumenSize, LumenType } from '../../design/lumen';
import { useRoles, useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { clientForHost } from '../../services';
import { useHostById } from '../hosts/useHostById';
import { humanizeError } from '../../core/humanizeError';
import { appIcons, type AppIcon } from './appIcons';
import { FORCE_KILL_AFTER_MS, catalogWait, closedOnComputer, cooldownSeconds, launchSuppressed, nowMs, appIconKey, appMeta, filterApps, killFailure, killPhase, launchFailure, launchOutcome, LAUNCH_CONFIRM_TIMEOUT_MS, platformKey, pruneKills, runningProcesses, type IconKey } from './appsLogic';
import { useAppsEvents } from './useAppsEvents';

const ICONS: Record<IconKey, LucideIcon> = { browser: Globe, code: Code, office: FileText, media: Play, terminal: Terminal, system: Settings, monitor: Monitor };

type Failure = { kind: 'denied' | 'unsupported' | 'error'; message: string };
type Load = { catalog: HostAppCatalog } | { failure: Failure };

/**
 * Apps the computer chose to expose for one paired host (the Apps tab and the host route both render this). Launch sends
 * only the server-issued id and the agent re-checks it; the list is what `view_apps` allows (a 403 is the not-allowed
 * state) and the Run buttons are what `launch_apps` allows (`launchAllowed` from the same response).
 */
export function AppsScreen({ hostId, chrome = true }: { hostId: string; chrome?: boolean }) {
  const c = useScheme();
  const router = useRouter();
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
    if (!host) return { failure: { kind: 'error', message: 'This computer is no longer paired.' } };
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

  const more = async () => {
    const pick = await dialogs.choose({
      title: host?.label ?? t('hostAppsTitle'),
      options: [
        { value: 'refresh', label: t('hostAppsRefreshTooltip'), icon: <RefreshCw size={20} color={c.onSurface} /> },
        { value: 'settings', label: t('settingsTitle'), icon: <Settings size={20} color={c.onSurface} /> },
      ],
    });
    if (pick === 'refresh') reload();
    if (pick === 'settings') router.push({ pathname: '/host/[id]/settings', params: { id: hostId } });
  };

  const centered = (icon: React.ReactNode, title: string, message: string, action?: React.ReactNode) => (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Spacing.xl, gap: Spacing.md2 }}>
      {icon}
      <Text style={[LumenType.title, { textAlign: 'center' }]}>{title}</Text>
      <Text style={[LumenType.meta, { textAlign: 'center' }]} color={c.onSurfaceVariant}>{message}</Text>
      {action}
    </View>
  );

  let body: React.ReactNode;
  if (host === null) {
    body = centered(<Monitor size={48} color={c.onSurfaceVariant} />, 'Computer not found', 'This computer is no longer paired.');
  } else if (failure?.kind === 'denied') {
    body = centered(<ShieldAlert size={48} color={c.primary} />, t('hostAppsAccessDeniedTitle'), t('hostAppsAccessDeniedMessage'), <Button kind="neutral" label={t('retryButton')} onPress={reload} />);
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
    body = centered(<Monitor size={48} color={c.onSurfaceVariant} />, t('hostAppsEmptyTitle'), t('hostAppsEmptyMessage'));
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
        contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: Spacing.lg, gap: 10 }}
        ListHeaderComponent={
          <View style={{ gap: Spacing.md2, marginBottom: 2 }}>
            {catalog.launchAllowed ? null : <HintCard kind="warning" text={t('hostAppsLaunchPermissionOffHint')} />}
            <SearchBar value={query} onChange={setQuery} placeholder={t('hostAppsSearchHint')} />
            {query.trim() !== '' ? (
              <Text style={[LumenType.meta, { paddingHorizontal: Spacing.xs }]} color={c.onSurfaceVariant}>{t('hostAppsMatches', { count: shown.length })}</Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          <View style={{ alignItems: 'center', gap: 6, padding: Spacing.lg }}>
            <SearchX size={32} color={c.onSurfaceVariant} />
            <Text style={LumenType.rowTitle}>{t('hostAppsNoMatchesTitle')}</Text>
            <Text style={LumenType.meta} color={c.onSurfaceVariant}>{t('hostAppsNoMatchesMessage')}</Text>
          </View>
        }
        renderItem={({ item }) => <AppCard host={host} app={item} launching={launching.has(item.id) || opening.has(item.id)} launchAllowed={catalog.launchAllowed} kills={kills} onRun={() => void launch(item)} onKill={(p, force) => void kill(item, p, force)} onKillAll={() => void killAll(item)} />}
      />
    );
  }

  const subtitle = catalog ? `${t('hostAppsCount', { count: catalog.apps.length })} · ${t(platformKey(catalog.platform))}` : undefined;
  return (
    <View style={{ flex: 1 }}>
      {chrome ? (
        <>
          <TopBar
            context={`${host?.label ?? ''}${host ? ' · ' : ''}Apps`}
            sub="Host workspace"
            right={catalog ? <StatePill label={catalog.launchAllowed ? 'Can launch' : 'View only'} tone={catalog.launchAllowed ? 'safe' : 'muted'} /> : undefined}
            onMore={host ? () => void more() : undefined}
          />
          <PageHead title="Applications" subtitle={subtitle} />
        </>
      ) : (
        <Stack.Screen
          options={{
            headerRight: () => (
              <AppBarIconButton label={t('hostAppsRefreshTooltip')} onPress={reload}>
                <RefreshCw size={19} color={c.onSurfaceVariant} />
              </AppBarIconButton>
            ),
          }}
        />
      )}
      {body}
    </View>
  );
}

/** Size of the real icon inside the 46 dp tile. */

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

/** `.app-card` + `.app-row`: a 46 dp role-tinted icon tile, name and real meta, then the Run button. */
function AppCard({ host, app, launching, launchAllowed, kills, onRun, onKill, onKillAll }: { host: Host | null | undefined; app: HostApp; launching: boolean; launchAllowed: boolean; kills: ReadonlyMap<string, number>; onRun: () => void; onKill: (p: HostAppProcess, force: boolean) => void; onKillAll: () => void }) {
  const c = useScheme();
  const roles = useRoles();
  const key = appIconKey(app);
  const Icon = ICONS[key];
  const tone = appTone(key, roles, c.onSurfaceVariant);
  const canRun = launchAllowed && app.launchable;
  const meta = appMeta(app, launchAllowed);
  const icon = useAppIcon(host, app.id);
  const running = app.running === true;
  const processes = runningProcesses(app);
  const allClosing = processes.length > 0 && processes.every((p) => kills.has(p.id));
  return (
    <GroupedCard padded={false} style={{ padding: Spacing.md2 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.md2 }}>
        <View style={{ width: LumenSize.appIconTile, height: LumenSize.appIconTile, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: icon ? 'transparent' : mix(tone, c.surfaceContainerHigh, 0.19) }}>
          {icon ? (
            <Image source={{ uri: icon.uri }} style={{ width: LumenSize.appIconTile, height: LumenSize.appIconTile }} contentFit="contain" />
          ) : (
            <Icon size={24} color={tone} />
          )}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={LumenType.name} numberOfLines={1}>{app.name}</Text>
          {meta ? <Text style={[LumenType.meta, { marginTop: 2 }]} color={c.onSurfaceVariant} numberOfLines={2}>{meta}</Text> : null}
        </View>
        {running ? <Button kind="neutral" size="s" destructive label={allClosing ? t('hostAppClosingButton') : t('hostAppKillButton')} disabled={allClosing} onPress={onKillAll} /> : <RunButton label={launching ? t('hostAppStartingButton') : t('hostAppRunButton')} off={!canRun} busy={launching} onPress={onRun} />}
      </View>
      {running && processes.length > 1 ? (
        <View style={{ marginTop: Spacing.md2, paddingTop: Spacing.sm, borderTopWidth: 1, borderTopColor: c.rule2 }}>
          <Text style={[LumenType.meta, { minHeight: 32 }]} numberOfLines={1}>{t('hostAppProcessCount', { count: processes.length })}</Text>
          {processes.map((p) => (
            <ProcessRow key={p.id} proc={p} sentAt={kills.get(p.id)} onKill={onKill} />
          ))}
        </View>
      ) : null}
    </GroupedCard>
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

/** `.run` / `.run.off`: flat, green (`safe`) with button text, or the raised surface with muted text when it cannot run. */
function RunButton({ label, off, busy, onPress }: { label: string; off: boolean; busy: boolean; onPress: () => void }) {
  const c = useScheme();
  const fg = off ? c.onSurfaceVariant : c.onPrimary;
  return (
    <Pressable onPress={off || busy ? undefined : onPress} disabled={off || busy} accessibilityLabel={off ? `${label} unavailable` : label} accessibilityState={{ disabled: off, busy }} hitSlop={4}>
      <View style={{ minWidth: 76, minHeight: 48, paddingHorizontal: 14, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, backgroundColor: off ? c.surfaceContainerHigh : c.primary, opacity: busy ? 0.7 : 1 }}>
        {busy ? <ActivityIndicator size="small" color={fg} /> : off ? null : <Play size={16} color={fg} />}
        <Text style={LumenType.pill} color={fg} numberOfLines={1}>{off ? 'Off' : label}</Text>
      </View>
    </Pressable>
  );
}

function appTone(key: IconKey, roles: ReturnType<typeof useRoles>, neutral: string): string {
  switch (key) {
    case 'code':
      return roles.transfer;
    case 'browser':
      return roles.warn;
    case 'media':
      return roles.route;
    case 'terminal':
      return roles.folder;
    case 'office':
      return roles.doc;
    default:
      return neutral;
  }
}
