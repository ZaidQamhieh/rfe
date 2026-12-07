import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Activity, ChevronRight, EllipsisVertical, Link, Power, RefreshCw, Settings, ShieldCheck } from 'lucide-react-native';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';

import type { Host } from '../../../core/models/host';
import { AppBarIconButton, Button, Emoji, Group, Loading, RingHero, Row, useDialogs, useToast } from '../../../design/components';
import { useScheme } from '../../../design/theme';
import { buildRouteRows, connectHeadline, STATE_LABEL, summarize, type RouteRow } from '../../../features/hosts/connectLogic';
import { ConnectionDiagnosticsSheet } from '../../../features/hosts/ConnectionDiagnosticsSheet';
import { HostGone } from '../../../features/hosts/HostGone';
import { useHostById } from '../../../features/hosts/useHostById';
import { useHostStatus } from '../../../features/hosts/useHostStatus';
import { useRouteProbe } from '../../../features/hosts/useRouteProbe';
import { wakeHost } from '../../../features/hosts/useWorkspaces';
import { useEditInternetAddress } from '../../../features/settings/useEditInternetAddress';
import { t } from '../../../i18n';
import { Spacing } from '../../../design/tokens';

/** Connect: every route this phone can use to reach a computer (local network, Tailscale, direct HTTPS) with what the last check found. */
export default function ConnectRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const host = useHostById(id);
  if (host === undefined) return <Loading />;
  if (host === null) return <HostGone context={t('connectMethodsTitle')} />;
  return <Connect initialHost={host} />;
}

/**
 * The connection screen for one computer: its nameplate with a lamp, a flat block saying whether it can be reached (with
 * "Try now" / "Check connection" when it cannot), then one flat row per way in. Checks run through [useRouteProbe].
 */
function Connect({ initialHost }: { initialHost: Host }) {
  const [host, setHost] = useState(initialHost);
  const editInternetAddress = useEditInternetAddress(host, setHost);
  const c = useScheme();
  const router = useRouter();
  const dialogs = useDialogs();
  const toast = useToast();
  const probe = useRouteProbe(host);
  const [sheet, setSheet] = useState(false);
  const { lastSeen } = useHostStatus(host);

  const rows = buildRouteRows(host, probe.results, probe.current);
  const summary = summarize(rows);
  const head = connectHeadline(summary, host.label, lastSeen);
  const openSettings = () => router.push({ pathname: '/host/[id]/settings', params: { id: host.id } });
  const recheck = probe.running ? () => {} : probe.rerun;
  const more = async () => {
    const picked = await dialogs.choose<'check' | 'details' | 'wake' | 'internet' | 'trust' | 'settings'>({
      title: host.label,
      options: [
        { value: 'check', label: t('giCheckConnection'), icon: <RefreshCw size={18} color={c.onSurfaceVariant} /> },
        { value: 'details', label: t('connectionDiagnosticsTitle'), icon: <Activity size={18} color={c.onSurfaceVariant} /> },
        ...(host.macAddress ? [{ value: 'wake' as const, label: t('wakeButton'), icon: <Power size={18} color={c.onSurfaceVariant} /> }] : []),
        // The row opens the check once an address is saved, so changing or clearing it lives here.
        { value: 'internet', label: t('internetRouteDialogTitle'), icon: <Link size={18} color={c.onSurfaceVariant} /> },
        { value: 'trust', label: t('connectTrustAccess'), icon: <ShieldCheck size={18} color={c.onSurfaceVariant} /> },
        { value: 'settings', label: t('settingsMenuItem'), icon: <Settings size={18} color={c.onSurfaceVariant} /> },
      ],
    });
    if (picked === 'check') probe.rerun();
    else if (picked === 'details') setSheet(true);
    else if (picked === 'wake') await wakeHost(host, toast);
    else if (picked === 'internet') await editInternetAddress();
    else if (picked === 'trust') router.push({ pathname: '/host/[id]/trust', params: { id: host.id } });
    else if (picked === 'settings') openSettings();
  };

  const thingOf = (r: RouteRow) => (r.route === 'lan' ? 'antenna_bars' : r.route === 'tailscale' ? 'key' : 'link');
  const onRow = (r: RouteRow) => {
    if (r.address !== null) return () => setSheet(true);
    return r.route === 'directHttps' ? () => void editInternetAddress() : undefined;
  };
  const stateLabel = (r: RouteRow) => (r.state === 'notConfigured' && r.route === 'tailscale' ? t('connectNotFound') : STATE_LABEL[r.state]);
  const latency = rows.find((r) => r.state === 'current')?.latencyMs;

  return (
    <View style={{ flex: 1, backgroundColor: c.surface }}>
      <Stack.Screen
        options={{
          headerShown: true,
          title: t('aboutComputerConnection'),
          headerRight: () => (
            <AppBarIconButton label={t('moreTooltip')} onPress={() => void more()}>
              <EllipsisVertical size={22} color={c.onSurfaceVariant} />
            </AppBarIconButton>
          ),
        }}
      />
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: Spacing.xl }}>
        <RingHero
          icon={<Emoji name="satellite_antenna" size={40} off={summary === 'offline'} />}
          tone={summary === 'online' ? 'go' : summary === 'offline' ? 'stop' : 'ink'}
          title={head.title}
          line={head.body ?? (latency !== undefined ? `${latency} ms` : undefined)}
        />
        <View style={{ paddingHorizontal: Spacing.md, paddingTop: Spacing.md, gap: Spacing.sm }}>
          <Button size="lg" label={head.retryLabel} onPress={recheck} renderIcon={(k) => <RefreshCw size={18} color={k} />} />
          {head.lost ? <Button kind="text" label={head.detailsLabel} onPress={() => setSheet(true)} /> : null}
        </View>
        <Group title={t('connectMethodsTitle')}>
          {rows.map((r) => (
            <Row
              key={r.route}
              lead={<Emoji name={thingOf(r)} size={28} />}
              title={r.title}
              subtitle={stateLabel(r)}
              onPress={onRow(r)}
              accessibilityLabel={`${r.title}, ${stateLabel(r)}`}
              trailing={onRow(r) ? <ChevronRight size={20} color={c.onSurfaceVariant} /> : undefined}
            />
          ))}
        </Group>
        <Group>
          <Row lead={<Emoji name="bar_chart" size={28} />} title={t('connectionDiagnosticsTitle')} onPress={() => setSheet(true)} trailing={<ChevronRight size={20} color={c.onSurfaceVariant} />} />
        </Group>
      </ScrollView>
      {sheet && <ConnectionDiagnosticsSheet host={host} probe={probe} onClose={() => setSheet(false)} />}
    </View>
  );
}
