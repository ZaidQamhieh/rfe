import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Activity, EllipsisVertical, RefreshCw, Settings } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { canManageHost, hasAppCapabilities, type AgentStatus, type AuditEntry, type Device } from '../../../core/api/models';
import { AgentApiError } from '../../../core/api/agentClient';
import { CertPinMismatch, normalizeFingerprint } from '../../../core/api/pin';
import { formatDate, relativeOrDate } from '../../../core/format';
import type { Host } from '../../../core/models/host';
import { AppBarIconButton, Button, Emoji, Group, Loading, RingHero, Row, Text, useDialogs, type EmojiName } from '../../../design/components';
import { LumenType } from '../../../design/lumen';
import { Spacing } from '../../../design/tokens';
import { useScheme } from '../../../design/theme';
import { HostGone } from '../../../features/hosts/HostGone';
import { useHostById } from '../../../features/hosts/useHostById';
import { useHostStatus } from '../../../features/hosts/useHostStatus';
import { buildPermissions, type AppsProbe, identityState, PERMISSION_COPY, type PermissionKey } from '../../../features/hosts/trustLogic';
import { humanizeError } from '../../../core/humanizeError';
import { ComputerStateView } from '../../../features/hosts/ComputerStateView';
import { GettingInBar, IdentityChangedView, TechnicalDetails } from '../../../features/pairing/GettingInViews';
import { useActiveHost } from '../../../state/activeHost';
import { auditLabel } from '../../../features/settings/hostSettingsLogic';
import { t } from '../../../i18n';
import { clientForHost, hostStore } from '../../../services';

const MIN_CHECK_MS = 1500;

type Loaded = { status: AgentStatus; me: Device | undefined; audit: AuditEntry[] | null; apps: AppsProbe };
type Snapshot = { pinned: boolean | null; pin: string | null; outcome: 'loading' | 'ok' | 'pinMismatch' | 'failed'; loaded: Loaded | null; error: string | null };

const AUDIT_SHOWN = 4;

/** Trust: what this phone is to the computer. Identity pin, this phone's grants, safety switches and recent activity, from the host's real answers. */
export default function TrustRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const host = useHostById(id);
  if (host === undefined) return <Loading />;
  if (host === null) return <HostGone context={t('trustTitle')} />;
  return <Trust host={host} />;
}

/** What the apps endpoint itself says this phone may do: a catalog means it may view, `launchAllowed` says whether it may launch, a 403 means neither. */
async function probeApps(client: { listApps: () => Promise<{ launchAllowed: boolean }> }): Promise<AppsProbe> {
  try {
    const catalog = await client.listApps();
    return { view: true, launch: catalog.launchAllowed === true };
  } catch (e) {
    if (e instanceof AgentApiError && e.statusCode === 403) return { view: false, launch: false };
    return null;
  }
}

function Trust({ host }: { host: Host }) {
  const c = useScheme();
  const router = useRouter();
  const dialogs = useDialogs();
  const insets = useSafeAreaInsets();
  const [snap, setSnap] = useState<Snapshot>({ pinned: null, pin: null, outcome: 'loading', loaded: null, error: null });
  const [refreshing, setRefreshing] = useState(false);
  const { lastSeen } = useHostStatus(host);

  const fetchAll = useCallback(async (): Promise<Snapshot> => {
    const pin = normalizeFingerprint(await hostStore.getPin(host.id));
    const pinned = pin !== null;
    try {
      const client = await clientForHost(host, true);
      const status = await client.status();
      const devices = await client.listDevices().catch(() => [] as Device[]);
      const audit = canManageHost(status) ? await client.audit({ limit: AUDIT_SHOWN }).catch(() => null) : null;
      const me = devices.find((d) => d.current);
      // Only the owner can read this phone's device record; otherwise ask the apps endpoint what it allows.
      const apps = me && hasAppCapabilities(me) ? null : await probeApps(client);
      return { pinned, pin, outcome: 'ok', loaded: { status, me, audit, apps }, error: null };
    } catch (e) {
      return { pinned, pin, outcome: e instanceof CertPinMismatch ? 'pinMismatch' : 'failed', loaded: null, error: humanizeError(e) };
    }
  }, [host]);

  /** The check, held on screen long enough to be read: an unreachable computer fails almost at once. */
  const check = useCallback(
    async () => (await Promise.all([fetchAll(), new Promise<void>((done) => setTimeout(done, MIN_CHECK_MS))]))[0],
    [fetchAll],
  );

  useEffect(() => {
    let live = true;
    void check().then((s) => live && setSnap(s));
    return () => {
      live = false;
    };
  }, [check]);
  const reload = async () => {
    setSnap((s) => ({ ...s, outcome: 'loading' }));
    setSnap(await check());
  };

  const identity = identityState({ pinned: snap.pinned, outcome: snap.outcome });
  const { loaded } = snap;
  const owner = loaded ? canManageHost(loaded.status) : false;
  const goSettings = () => router.push({ pathname: '/host/[id]/settings', params: { id: host.id } });
  const goConnect = () => router.push({ pathname: '/host/[id]/connect', params: { id: host.id } });

  const more = async () => {
    const picked = await dialogs.choose<'refresh' | 'connect' | 'settings'>({
      title: host.label,
      options: [
        { value: 'refresh', label: t('refreshTooltip'), icon: <RefreshCw size={18} color={c.onSurfaceVariant} /> },
        { value: 'connect', label: t('trustConnection'), icon: <Activity size={18} color={c.onSurfaceVariant} /> },
        { value: 'settings', label: t('settingsMenuItem'), icon: <Settings size={18} color={c.onSurfaceVariant} /> },
      ],
    });
    if (picked === 'refresh') await reload();
    else if (picked === 'connect') goConnect();
    else if (picked === 'settings') goSettings();
  };

  const icons: Record<PermissionKey, EmojiName> = {
    browse: 'file_folder',
    download: 'inbox_tray',
    upload: 'outbox_tray',
    modify: 'memo',
    delete: 'wastebasket',
    share: 'link',
    viewApps: 'window',
    launchApps: 'window',
  };
  const thing = (name: EmojiName) => <Emoji name={name} size={40} />;
  const value = (label: string) => <Text muted style={LumenType.meta}>{label}</Text>;

  /** Forget the computer after one confirmation; its saved identity, token and cached files go with it. */
  const forget = async () => {
    const ok = await dialogs.confirm({ title: t('forgetComputerTitle'), description: t('forgetComputerConfirm', { hostLabel: host.label }), confirmLabel: t('forgetButton'), cancelLabel: t('cancelButton'), destructive: true });
    if (!ok) return;
    await hostStore.removeHost(host.id);
    useActiveHost.getState().clearActiveIfHost(host.id);
    router.dismissTo('/');
  };

  if (identity === 'mismatch' || identity === 'unpinned') {
    // Addresses, the error text and (for an owner) the last few account events go under "Technical details", closed.
    const activity = loaded && owner && loaded.audit ? loaded.audit.slice(0, AUDIT_SHOWN).map((e) => `${auditLabel(e.action)} · ${relativeOrDate(e.at)}`) : [];
    const details = [host.address, snap.error ?? '', ...(activity.length > 0 ? [t('trustActivityTitle'), ...activity] : [])];
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen options={{ headerShown: false }} />
        <IdentityChangedView name={host.label} kind={identity === 'mismatch' ? 'changed' : 'unknown'} details={details} onAddAgain={() => router.push('/pair')} onForget={() => void forget()} onNotNow={() => router.back()} />
      </View>
    );
  }
  if (identity === 'unreachable') {
    return (
      <View style={{ flex: 1, backgroundColor: c.surface }}>
        <Stack.Screen options={{ headerShown: false }} />
        <GettingInBar onClose={() => router.back()} back />
        <ComputerStateView kind="lost" name={host.label} lastSeen={lastSeen} onRetry={() => void reload()} onCheck={goConnect} />
        <Text muted style={[LumenType.note, { paddingVertical: Spacing.md2, paddingHorizontal: Spacing.md, textAlign: 'center' }]}>
          {t('trustPinned')}
        </Text>
        <TechnicalDetails lines={[host.address, snap.error ?? '']} />
      </View>
    );
  }

  const verified = identity === 'verified';
  const pinnedLine =
    snap.pinned === null
      ? t('trustCheckingSaved')
      : loaded?.me?.created
        ? t('trustPinnedWithDate', { date: formatDate(new Date(loaded.me.created)) })
        : t('trustPinned');

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          headerShown: true,
          title: t('trustTitle'),
          headerRight: () => (
            <AppBarIconButton label={t('moreTooltip')} onPress={() => void more()}>
              <EllipsisVertical size={22} color={c.onSurfaceVariant} />
            </AppBarIconButton>
          ),
        }}
      />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: insets.bottom + Spacing.xl }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              setSnap(await fetchAll());
              setRefreshing(false);
            }}
          />
        }
      >
        <RingHero icon={<Emoji name="key" size={40} />} tone={verified ? 'go' : 'ink'} title={t(verified ? 'trustIsTrusted' : 'trustCheckingName', { name: host.label })} line={pinnedLine} />
        {snap.outcome === 'loading' && snap.loaded === null ? <ActivityIndicator style={{ marginTop: Spacing.md }} color={c.primary} /> : null}
        {snap.error ? (
          <Text muted style={[LumenType.note, { paddingHorizontal: Spacing.xl, paddingTop: Spacing.sm, textAlign: 'center' }]}>
            {snap.error}
          </Text>
        ) : null}

        {loaded ? (
          <>
            <Group title={t('trustThisPhoneCan')}>
              {buildPermissions(loaded.status, loaded.me, loaded.apps).map((p) => (
                <Row
                  key={p.key}
                  lead={thing(icons[p.key])}
                  title={PERMISSION_COPY[p.key].title}
                  subtitle={p.note ?? PERMISSION_COPY[p.key].subtitle}
                  trailing={value(p.allowed === null ? t('trustNotReported') : p.allowed ? t('phonesAllowed') : t('trustNotAllowed'))}
                />
              ))}
            </Group>
            {loaded.me?.jailRoot ? (
              <Text muted style={[LumenType.note, { paddingHorizontal: Spacing.xl, paddingTop: Spacing.sm }]}>
                {t('limitedTo', { path: loaded.me.jailRoot })}
              </Text>
            ) : null}
            <Group title={t('trustAccessAndSafety')}>
              <Row lead={thing('locked_with_key')} title={t('readOnlyMode')} subtitle={loaded.status.readOnly ? t('writesRejected') : loaded.status.fileCapabilities?.modify === false ? undefined : t('phoneCanModify')} trailing={value(loaded.status.readOnly ? t('switchOn') : t('switchOff'))} />
              <Row lead={thing('link')} title={t('enableShareLinks')} subtitle={loaded.status.allowSharing ? t('shareLinksEnabledHint') : undefined} trailing={value(loaded.status.allowSharing ? t('switchOn') : t('switchOff'))} />
              <Row lead={thing('bust_in_silhouette')} title={t('trustSignedInWith')} trailing={value(loaded.me ? (loaded.me.viaLogin ? t('trustAccount') : t('pairingCodeLabel')) : t('trustNotReported'))} />
              <Row
                lead={thing('mobile_phone')}
                title={t('trustPaired')}
                subtitle={loaded.me?.created ? `${formatDate(new Date(loaded.me.created))}${loaded.me.lastVersion ? ` · ${t('trustAppVersion', { version: loaded.me.lastVersion })}` : ''}` : undefined}
                trailing={value(loaded.me?.created ? relativeOrDate(new Date(loaded.me.created)) : t('trustNotReported'))}
              />
            </Group>
          </>
        ) : snap.outcome === 'loading' ? null : (
          <Text muted style={[LumenType.note, { paddingHorizontal: Spacing.xl, paddingTop: Spacing.md, textAlign: 'center' }]}>
            {t('trustAccessShownLater')}
          </Text>
        )}

        {loaded && owner && loaded.audit && loaded.audit.length > 0 ? (
          <Group title={t('trustActivityTitle')}>
            {loaded.audit.slice(0, AUDIT_SHOWN).map((e) => (
              <Row key={e.id} lead={thing('scroll')} title={auditLabel(e.action)} subtitle={[e.actor, e.target, e.detail].filter(Boolean).join(' · ') || undefined} trailing={value(relativeOrDate(e.at))} />
            ))}
          </Group>
        ) : loaded ? (
          <Text muted style={[LumenType.note, { paddingHorizontal: Spacing.xl, paddingTop: Spacing.md, textAlign: 'center' }]}>
            {owner ? t('activityLogEmpty') : t('activityLogAdminOnly')}
          </Text>
        ) : null}

        <Group title={t('trustMore')}>
          <Row lead={thing('satellite_antenna')} title={t('trustConnection')} subtitle={t('trustConnectionSubtitle')} onPress={goConnect} />
          <Row lead={thing('gear')} title={t('settingsMenuItem')} subtitle={t('trustSettingsSubtitle')} onPress={goSettings} />
        </Group>
        <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md }}>
          <Button kind="neutral" destructive size="lg" label={t('forgetComputerRow')} onPress={() => void forget()} />
        </View>
      </ScrollView>
    </View>
  );
}
