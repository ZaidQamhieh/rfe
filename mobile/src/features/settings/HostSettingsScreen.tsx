import Constants from 'expo-constants';
import { Stack, useRouter } from 'expo-router';
import { Check, ChevronDown, ChevronUp, Gauge, Lock, LogOut, Power, ShieldAlert, Trash2 } from 'lucide-react-native';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, View } from 'react-native';

import { CertPinMismatch } from '../../core/api/pin';
import { canManageHost, type BandwidthSettings, type Drive } from '../../core/api/models';
import { refreshFileCapabilities } from '../explorer/useFileCapabilities';
import { formatDate, formatSize } from '../../core/format';
import { ROUTE_NAME, routeForAddress, type Host } from '../../core/models/host';
import { Button, Disclosure, Emoji, type EmojiName, GroupedCard, OfflineBanner, Pressable, Ring, Text, useDialogs, useToast } from '../../design/components';
import { LumenType } from '../../design/lumen';
import { useScheme } from '../../design/theme';
import { Spacing } from '../../design/tokens';
import { t } from '../../i18n';
import { clientForHost, hostStore } from '../../services';
import { useActiveHost } from '../../state/activeHost';
import { useResolvedVisibility, useSettings } from '../../state/settings';
import { ConnectionDiagnosticsSheet } from '../hosts/ConnectionDiagnosticsSheet';
import { identityState, type IdentityState } from '../hosts/trustLogic';
import { useHostOffline } from '../hosts/useHostStatus';
import { useWaking, wakeHost } from '../hosts/useWorkspaces';
import { humanizeError } from '../../core/humanizeError';
import { ignoreError } from '../../core/log';
import { bandwidthLabel, bandwidthOptions, parseSettingsSnapshot, settingsSnapshotJson, type SettingsSnapshot } from './hostSettingsLogic';
import { InfoRow, NavRow, SettingsSection, ToggleRow, ValueRow } from './parts';
import { useEditInternetAddress } from './useEditInternetAddress';
import { VisibilityEditor } from './VisibilityEditor';
import { withVisibilityOverride } from './visibilityEdit';

/** Settings fetched in this visit; `activeAddress` is the route that answered, so it is never saved. */
type Loaded = SettingsSnapshot & { activeAddress: string };
type Fetched = { ok: Loaded } | { error: string; mismatch: boolean };

const ZERO_BANDWIDTH = { maxUploadBytesPerSec: 0, maxDownloadBytesPerSec: 0 };

type Section = 'connection' | 'computer' | 'wake' | 'about';

const SEAL_TITLE = {
  checking: 'settingsSealChecking',
  verified: 'settingsSealTrusted',
  unreachable: 'settingsSealUnreachable',
  mismatch: 'settingsSealMismatch',
  unpinned: 'settingsSealUnpinned',
} as const satisfies Record<IdentityState, string>;

/** The ring at the top: green once the pinned identity answered just now, red when it does not match. Opens Trust. */
function TrustSeal({ name, state, pairedAt, onPress }: { name: string; state: IdentityState; pairedAt?: number; onPress: () => void }) {
  const c = useScheme();
  const bad = state === 'mismatch' || state === 'unpinned';
  const title = t(SEAL_TITLE[state], { name });
  const line = state === 'unpinned' ? undefined : pairedAt ? t('settingsPinnedDate', { date: formatDate(new Date(pairedAt)) }) : t('settingsPinned');
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={line ? title + ', ' + line : title} pressedScale={1}>
      <View style={{ alignItems: 'center', gap: Spacing.xs, paddingHorizontal: Spacing.md, paddingTop: Spacing.md2 }}>
        <Ring key={state} percent={state === 'checking' ? undefined : 100} tone={bad ? 'stop' : state === 'verified' ? 'go' : 'ink'} draw label={title}>
          {bad ? <ShieldAlert size={40} color={c.stop} /> : state === 'verified' ? <Check size={40} color={c.go} /> : <Lock size={40} color={c.onSurfaceVariant} />}
        </Ring>
        <Text style={[LumenType.rowTitle, { textAlign: 'center', marginTop: Spacing.sm }]}>{title}</Text>
        {line ? (
          <Text style={[LumenType.note, { textAlign: 'center' }]} muted>
            {line}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** One row of the settings card; tapping it opens its controls in place. */
function CardSection({ thing, title, summary, open, onPress, divided, children }: { thing: EmojiName; title: string; summary: string; open: boolean; onPress: () => void; divided?: boolean; children: ReactNode }) {
  const c = useScheme();
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View style={divided ? { borderTopWidth: 1, borderTopColor: c.rule } : undefined}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded: open }} pressedScale={1}>
        <View style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.md3 }}>
          <Emoji name={thing} size={28} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={LumenType.rowTitle}>{title}</Text>
            <Text style={LumenType.note} numberOfLines={1} muted>
              {summary}
            </Text>
          </View>
          <Chevron size={20} color={c.onSurfaceVariant} />
        </View>
      </Pressable>
      {open ? <View style={{ paddingBottom: Spacing.sm }}>{children}</View> : null}
    </View>
  );
}

/**
 * Per-host settings: agent name and access, connection routes, bandwidth limits, allowed folders, what this phone
 * may do there. While the computer does not answer it shows the last saved values, keeps the phone-side controls
 * working, disables the rest with a reason, and loads again once the shared reachability check finds it.
 */
export function HostSettingsScreen({ host: initialHost }: { host: Host }) {
  const c = useScheme();
  const router = useRouter();
  const toast = useToast();
  const reportUpdateFailed = (e: unknown) => toast.error(t('updateFailed', { error: humanizeError(e) }));
  const dialogs = useDialogs();
  const [host, setHost] = useState(initialHost);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  /** Which card rows are open. */
  const [open, setOpen] = useState<Partial<Record<Section, boolean>>>({});
  const toggle = (section: Section) => setOpen((o) => ({ ...o, [section]: !o[section] }));
  const [pinned, setPinned] = useState<boolean | null>(null);
  const [mismatch, setMismatch] = useState(false);
  const waking = useWaking(initialHost.id);
  const editInternetAddress = useEditInternetAddress(host, setHost);
  /** What an earlier visit saved; undefined while it is being read. */
  const [saved, setSaved] = useState<SettingsSnapshot | null | undefined>(undefined);
  const { offline, reason: offlineReason, status: offlineStatus } = useHostOffline(host);

  const fetchAll = useCallback(async (): Promise<Fetched> => {
    try {
      const client = await clientForHost(host);
      const status = await client.status();
      const [devices, drives, bandwidth] = await Promise.all([
        client.listDevices(),
        client.drives(),
        // Bandwidth is host-wide policy; a device that cannot manage the host does not fetch it.
        canManageHost(status) ? client.getBandwidth().catch(() => ZERO_BANDWIDTH) : Promise.resolve(ZERO_BANDWIDTH),
      ]);
      const me = devices.find((d) => d.current);
      return { ok: { status, deviceId: me?.id ?? null, pairedAt: me?.created || undefined, drives, bandwidth, activeAddress: client.activeAddress } };
    } catch (e) {
      return { error: humanizeError(e), mismatch: e instanceof CertPinMismatch };
    }
  }, [host]);
  const apply = useCallback((r: Fetched) => {
    setMismatch('mismatch' in r && r.mismatch);
    if ('ok' in r) {
      setData(r.ok);
      setError(null);
    } else setError(r.error);
  }, []);
  // Runs on opening, after a route edit, and again each time the computer stops being offline.
  useEffect(() => {
    if (offline) return;
    let live = true;
    void fetchAll().then((r) => live && apply(r));
    return () => {
      live = false;
    };
  }, [apply, fetchAll, offline]);
  useEffect(() => {
    let live = true;
    void hostStore
      .getSettingsSnapshot(initialHost.id)
      .then(parseSettingsSnapshot)
      .catch((e) => {
        ignoreError('read saved settings')(e);
        return null;
      })
      .then((r) => live && setSaved(r));
    return () => {
      live = false;
    };
  }, [initialHost.id]);
  useEffect(() => {
    let live = true;
    void hostStore
      .getPin(initialHost.id)
      .then((pin) => live && setPinned(pin !== null))
      .catch(ignoreError('read pinned identity'));
    return () => {
      live = false;
    };
  }, [initialHost.id]);
  useEffect(() => {
    if (data) void hostStore.setSettingsSnapshot(initialHost.id, settingsSnapshotJson(data)).catch(ignoreError('save settings'));
  }, [data, initialHost.id]);

  if (!data && (saved === undefined || (!offline && !error))) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Stack.Screen options={{ title: t('settingsTitle'), headerTitleAlign: 'center' }} />
        <ActivityIndicator color={c.primary} />
      </View>
    );
  }

  const view = data ?? saved;
  const s = view?.status;
  const owner = s ? canManageHost(s) : false;
  const deviceId = view?.deviceId;
  /** Why controls that act on the computer cannot be used now; null when they can. */
  const blocked = offline ? offlineReason : data ? null : t('settingsNotLoadedReason');
  const activeAddress = offline ? undefined : data?.activeAddress;
  const setLoaded = (patch: Partial<Loaded>) => setData((d) => (d ? { ...d, ...patch } : d));

  async function patch(change: { readOnly?: boolean; agentName?: string; allowSharing?: boolean }, success?: string) {
    if (!s) return;
    const prev = s;
    setLoaded({ status: { ...s, ...change } });
    try {
      const updated = await (await clientForHost(host)).updateSettings(change);
      setLoaded({ status: { ...s, ...updated } });
      // Read-only decides which file actions open screens offer.
      if (change.readOnly !== undefined) refreshFileCapabilities();
      if (success) toast.success(success);
    } catch (e) {
      setLoaded({ status: prev });
      reportUpdateFailed(e);
    }
  }

  async function editName() {
    const name = await dialogs.prompt({ title: t('renameAgentTitle'), initialValue: s?.agentName, confirmLabel: t('saveButton') });
    if (name) await patch({ agentName: name }, t('renamedTo', { newName: name }));
  }

  async function pickBandwidth(field: keyof BandwidthSettings, title: string) {
    if (!view) return;
    const { bandwidth } = view;
    const current = bandwidth[field];
    const picked = await dialogs.choose<string>({
      title,
      options: bandwidthOptions(current).map((v) => ({ value: String(v), label: bandwidthLabel(v), icon: v === current ? <Check size={18} color={c.primary} /> : <Gauge size={18} color={c.onSurfaceVariant} /> })),
    });
    if (picked === null) return;
    const next = { ...bandwidth, [field]: Number(picked) };
    setLoaded({ bandwidth: next });
    try {
      setLoaded({ bandwidth: await (await clientForHost(host)).setBandwidth(next) });
    } catch (e) {
      setLoaded({ bandwidth });
      reportUpdateFailed(e);
    }
  }

  /** After the host is forgotten locally, leave every screen that belonged to it. */
  async function leaveHost() {
    useActiveHost.getState().clearActiveIfHost(host.id);
    router.dismissAll();
  }

  async function disconnectThisDevice() {
    if (!deviceId) return;
    const name = s?.agentName || host.label || host.address;
    const ok = await dialogs.confirm({ title: t('disconnectDeviceTitle'), description: t('disconnectDeviceMessage', { pcName: name }), confirmLabel: t('disconnectButton'), cancelLabel: t('cancelButton'), destructive: true });
    if (!ok) return;
    try {
      await (await clientForHost(host)).deleteDevice(deviceId);
    } catch (e) {
      toast.error(t('disconnectFailed', { error: humanizeError(e) }));
      return;
    }
    // The token is dead the moment that call succeeds: clear the credentials locally and leave.
    try {
      await hostStore.removeHost(host.id);
    } catch (e) {
      reportUpdateFailed(e);
      return;
    }
    await leaveHost();
  }

  async function forgetThisDevice() {
    const ok = await dialogs.confirm({ title: t('forgetComputerTitle'), description: t('forgetComputerConfirm', { hostLabel: host.label }), confirmLabel: t('forgetButton'), cancelLabel: t('cancelButton'), destructive: true });
    if (!ok) return;
    try {
      await hostStore.removeHost(host.id);
    } catch (e) {
      // A keystore failure leaves the computer listed (secrets are deleted first); say so instead of failing silently.
      reportUpdateFailed(e);
      return;
    }
    await leaveHost();
  }

  const routeName = (address: string) => ROUTE_NAME[routeForAddress(host, address)]();
  const capable = (view?.drives ?? []).filter((d) => (d.totalBytes ?? 0) > 0);

  return (
    <ScrollView
      contentContainerStyle={{ paddingBottom: 48 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            apply(await fetchAll());
            setRefreshing(false);
          }}
        />
      }
    >
      <Stack.Screen options={{ title: t('settingsTitle'), headerTitleAlign: 'center' }} />
      {offline ? <OfflineBanner text={view ? t('settingsOfflineSaved', { status: offlineStatus }) : offlineStatus} /> : null}
      {!offline && !data && error ? (
        <View style={{ alignItems: 'flex-start', gap: Spacing.sm, paddingHorizontal: Spacing.md, paddingTop: Spacing.md2 }}>
          <Text accessibilityRole="alert">{t('errorLabel', { error })}</Text>
          <Button size="s" kind="outlined" label={t('retryButton')} onPress={() => void fetchAll().then(apply)} />
        </View>
      ) : null}
      {!s ? (
        <Text style={[LumenType.meta, { paddingHorizontal: Spacing.md, paddingTop: Spacing.md2 }]} muted>
          {t('settingsNeverLoaded')}
        </Text>
      ) : null}
      <TrustSeal
        name={s?.agentName || host.label || host.address}
        state={identityState({ pinned, outcome: mismatch ? 'pinMismatch' : offline ? 'failed' : data ? 'ok' : error ? 'failed' : 'loading' })}
        pairedAt={view?.pairedAt}
        onPress={() => router.push({ pathname: '/host/[id]/trust', params: { id: host.id } })}
      />
      <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md2 }}>
        <GroupedCard padded={false}>
          <CardSection thing="antenna_bars" title={t('settingsConnectionRow')} summary={activeAddress ? routeName(activeAddress) : t('currentRouteUnavailable')} open={!!open.connection} onPress={() => toggle('connection')}>
            <SettingsSection title={t('connectionRoutesTitle')}>
              <InfoRow thing="satellite_antenna" title={t('currentRouteLabel')} subtitle={activeAddress ? t('currentRouteVia', { route: routeName(activeAddress) }) : t('currentRouteUnavailable')} />
              <InfoRow thing="link" title={t('routeInternetName')} subtitle={host.internetAddress ? t('routeConfigured') : t('routeNotConfigured')} />
              <NavRow thing="gear" title={t('editInternetRouteTitle')} onPress={() => void editInternetAddress()} />
              <NavRow thing="bar_chart" title={t('connectionDiagnosticsTitle')} onPress={() => setDiagOpen(true)} />
            </SettingsSection>
            {view && owner ? (
              <SettingsSection title={t('limitsSection')}>
                <ValueRow thing="outbox_tray" title={t('bandwidthUploadLimit')} value={bandwidthLabel(view.bandwidth.maxUploadBytesPerSec)} disabledReason={blocked} onPress={() => void pickBandwidth('maxUploadBytesPerSec', t('bandwidthUploadLimit'))} />
                <ValueRow thing="inbox_tray" title={t('bandwidthDownloadLimit')} value={bandwidthLabel(view.bandwidth.maxDownloadBytesPerSec)} disabledReason={blocked} onPress={() => void pickBandwidth('maxDownloadBytesPerSec', t('bandwidthDownloadLimit'))} />
              </SettingsSection>
            ) : null}
            <View style={{ marginTop: Spacing.sm }}>
              <Disclosure label={t('aboutComputerTechnical')}>
                <TechnicalFact label={t('currentRouteLabel')} value={activeAddress || undefined} />
                <TechnicalFact label={t('routeLanName')} value={host.address} />
                <TechnicalFact label={t('routeTailscaleName')} value={host.tailscaleAddress && host.tailscaleAddress !== host.address ? host.tailscaleAddress : undefined} />
                <TechnicalFact label={t('routeInternetName')} value={host.internetAddress ?? t('routeNotConfigured')} />
              </Disclosure>
            </View>
          </CardSection>
          <CardSection thing="desktop_computer" title={t('settingsComputerRow')} summary={s?.agentName || host.label || host.address} open={!!open.computer} onPress={() => toggle('computer')} divided>
            {owner ? (
              <Text style={[LumenType.meta, { paddingHorizontal: Spacing.md, paddingTop: Spacing.md2 }]} muted>
                {t('securityWarning')}
              </Text>
            ) : null}
            {s ? (
              <>
                <SettingsSection title={t('agentSection')}>
                  {owner ? <ValueRow thing="desktop_computer" title={t('agentNameLabel')} value={s.agentName} disabledReason={blocked} onPress={editName} /> : <InfoRow thing="desktop_computer" title={t('agentNameLabel')} subtitle={s.agentName} />}
                </SettingsSection>

                <SettingsSection title={t('accessSection')}>
                  {owner ? (
                    <>
                      <ToggleRow thing="locked_with_key" title={t('readOnlyMode')} subtitle={s.readOnly ? t('writesRejected') : s.fileCapabilities?.modify === false ? undefined : t('phoneCanModify')} value={s.readOnly} disabledReason={blocked} onChange={(v) => void patch({ readOnly: v })} />
                      <ToggleRow thing="link" title={t('enableShareLinks')} subtitle={s.allowSharing ? t('shareLinksEnabledHint') : undefined} value={s.allowSharing} disabledReason={blocked} onChange={(v) => void patch({ allowSharing: v })} />
                    </>
                  ) : (
                    <>
                      <InfoRow thing="locked_with_key" title={t('readOnlyMode')} subtitle={s.readOnly ? t('writesRejected') : s.fileCapabilities?.modify === false ? undefined : t('phoneCanModify')} value={s.readOnly ? t('switchOn') : t('switchOff')} />
                      <InfoRow thing="link" title={t('enableShareLinks')} subtitle={s.allowSharing ? t('shareLinksEnabledHint') : undefined} value={s.allowSharing ? t('switchOn') : t('switchOff')} />
                    </>
                  )}
                </SettingsSection>
              </>
            ) : null}
            {s ? (
              <SettingsSection title={t('allowedFoldersSection')}>
                {s.accessDenied ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.md2, paddingHorizontal: Spacing.md }}>
                    <View style={{ width: 40, alignItems: 'center' }}>
                      <Emoji name="locked_with_key" size={28} />
                    </View>
                    <Text style={[LumenType.name, { flex: 1 }]} color={c.error}>
                      {t('deviceNoFolderAccess')}
                    </Text>
                  </View>
                ) : s.roots.length === 0 ? (
                  <Text style={[LumenType.meta, { paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm }]} muted>
                    {t('allFoldersAllowed')}
                  </Text>
                ) : (
                  s.roots.map((r) => <InfoRow key={r} thing="file_folder" title={r} />)
                )}
                <Text style={[LumenType.meta, { paddingHorizontal: Spacing.md, paddingTop: Spacing.xs }]} muted>
                  {t('managedOnPc')}
                </Text>
              </SettingsSection>
            ) : null}
            <DeviceVisibilitySection hostId={host.id} />
          </CardSection>
          <CardSection thing="electric_plug" title={t('aboutComputerWake')} summary={waking ? t('settingsWakeWaiting') : host.macAddress ? t('settingsWakeReady') : t('settingsWakeUnknown')} open={!!open.wake} onPress={() => toggle('wake')} divided>
            <View style={{ gap: Spacing.md2, padding: Spacing.md }}>
              <Text style={LumenType.meta} muted>
                {host.macAddress ? t('aboutComputerWakeHint') : t('wakeNotPossible', { hostname: host.label || host.address })}
              </Text>
              <Button label={t('settingsSendWake')} disabled={!host.macAddress || waking} renderIcon={(k) => <Power size={18} color={k} />} onPress={() => void wakeHost(host, toast)} />
            </View>
          </CardSection>
          <CardSection thing="information" title={t('aboutSection')} summary={t('settingsAppVersion', { version: Constants.expoConfig?.version ?? '' })} open={!!open.about} onPress={() => toggle('about')} divided>
            <SettingsSection>
              <InfoRow thing="desktop_computer" title={t('pcNameLabel')} subtitle={s?.agentName || host.label || host.address} />
              {capable.map((d) => (
                <DriveRow key={d.path} drive={d} />
              ))}
            </SettingsSection>
          </CardSection>
        </GroupedCard>
      </View>

      <View style={{ paddingHorizontal: Spacing.md }}>
      <SettingsSection title={t('dangerZoneSection')}>
        <View style={{ gap: Spacing.sm }}>
          <Button kind="outlined" destructive label={t('revokeAccessButton')} disabled={!deviceId} renderIcon={(k) => <LogOut size={18} color={k} />} onPress={() => void disconnectThisDevice()} />
          {!deviceId && blocked ? (
            <Text style={LumenType.meta} muted>
              {blocked}
            </Text>
          ) : null}
          <Button kind="outlined" destructive label={t('forgetThisDeviceButton')} renderIcon={(k) => <Trash2 size={18} color={k} />} onPress={() => void forgetThisDevice()} />
        </View>
      </SettingsSection>
      </View>

      {diagOpen && <ConnectionDiagnosticsSheet host={host} onClose={() => setDiagOpen(false)} />}
    </ScrollView>
  );
}

/** This device's own file-visibility rules for the host, or "follow the app default". */
function DeviceVisibilitySection({ hostId }: { hostId: string }) {
  const effective = useResolvedVisibility(hostId);
  const overrides = useSettings((x) => x.state.overrides);
  const setOverrides = useSettings((x) => x.setOverrides);
  const own = overrides[hostId];
  const overridden = own?.visibility !== undefined;
  return (
    <SettingsSection title={t('fileVisibilityDeviceSection')}>
      <ToggleRow
        thing="bookmark_tabs"
        title={t('overrideForDevice')}
        subtitle={overridden ? t('usingDeviceVisibility') : t('usingAppDefault')}
        value={overridden}
        onChange={(on) => void setOverrides({ ...overrides, [hostId]: withVisibilityOverride(own, effective, on) })}
      />
      {overridden ? <VisibilityEditor prefs={effective} onChange={(next) => void setOverrides({ ...overrides, [hostId]: { ...own, visibility: next } })} /> : null}
    </SettingsSection>
  );
}

/** One labelled technical value (an address) inside the closed Technical details fold; nothing when there is no value. */
function TechnicalFact({ label, value }: { label: string; value?: string }) {
  if (!value) return null;
  return (
    <View>
      <Text style={LumenType.meta} muted>
        {label}
      </Text>
      <Text style={LumenType.name} selectable>
        {value}
      </Text>
    </View>
  );
}

/** One disk of the computer: its picture, name, and used/free space in words ("OS" marks the system drive). */
function DriveRow({ drive }: { drive: Drive }) {
  const total = drive.totalBytes ?? 0;
  const free = drive.freeBytes ?? 0;
  const name = drive.label ? drive.label : drive.path;
  const p = { used: formatSize(total - free), total: formatSize(total), free: formatSize(free) };
  return (
    <View style={{ minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.sm, paddingHorizontal: Spacing.md }}>
      <View style={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
        <Emoji name="drive" size={32} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={LumenType.name}>
          {name}
        </Text>
        <Text muted style={LumenType.meta}>
          {t('driveCapacityLine', p)}
        </Text>
      </View>
      {drive.isOS ? (
        <Text muted style={LumenType.meta}>
          {t('osLabel')}
        </Text>
      ) : null}
    </View>
  );
}

